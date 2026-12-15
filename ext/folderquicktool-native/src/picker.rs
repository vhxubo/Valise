//! 系统「选择文件夹」对话框（Windows `IFileOpenDialog` + `FOS_PICKFOLDERS`）。
//!
//! 和 `shell.rs` 的 `ShellExecuteW` 一样只做最小 FFI，不引 `windows` / `windows-sys`。
//! 几个关键点：
//! * 对话框必须跑在 STA 线程上：Bridge 已经把它放进 `blocking` 的后台线程，
//!   这里自己 `CoInitializeEx(COINIT_APARTMENTTHREADED)`，结束后成对 `CoUninitialize`；
//! * 先 `GetOptions` 再按位或上 `FOS_PICKFOLDERS | FOS_ALLOWMULTISELECT | …`，
//!   不能直接 `SetOptions` 覆盖掉系统默认项；
//! * 用户取消时 `Show` 返回 `ERROR_CANCELLED`（0x800704C7），按「空结果」而不是错误处理；
//! * 结果通过 `IShellItemArray` 逐项取 `SIGDN_FILESYSPATH`，取完 `CoTaskMemFree`，
//!   再交给 `paths::normalize` 统一成 `C:\…` 形式。
//!
//! 手工声明的 vtable 下标（对照 Windows SDK `shobjidl_core.h` 的 `IFileOpenDialogVtbl`）：
//! `IUnknown` 3 个槽 + `IModalWindow::Show` = 3，`IFileDialog` 从 `SetFileTypes` 起算 ——
//! `SetOptions` = 9、`GetOptions` = 10、`SetFolder` = 12、`SetTitle` = 17；
//! `IFileOpenDialog` 自己追加的 `GetResults` = 27；`IShellItemArray`：`GetCount` = 7、
//! `GetItemAt` = 8；`IShellItem`：`GetDisplayName` = 5。

use crate::model::FolderPickResult;

/// 弹出系统「选择文件夹」对话框（支持多选），返回选中的绝对路径。
/// 取消时 `cancelled = true`、`paths` 为空。
pub fn pick_folders(initial_dir: &str, title: &str) -> Result<FolderPickResult, String> {
    #[cfg(windows)]
    {
        let paths = win::pick(initial_dir, title)?;
        let cancelled = paths.is_empty();
        Ok(FolderPickResult { cancelled, paths })
    }
    #[cfg(not(windows))]
    {
        let _ = (initial_dir, title);
        Err("「选择文件夹」目前只支持 Windows。".into())
    }
}

#[cfg(windows)]
mod win {
    use std::ffi::{OsStr, c_void};
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::ptr;

    use crate::paths;

    type Hr = i32;
    type Hwnd = *mut c_void;
    type ComPtr = *mut c_void;

    const E_CANCELLED: Hr = 0x8007_04C7u32 as i32;
    const CLSCTX_ALL: u32 = 23;
    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const COINIT_DISABLE_OLE1DDE: u32 = 0x4;

    // FILEOPENDIALOGOPTIONS
    const FOS_NOCHANGEDIR: u32 = 0x8;
    const FOS_PICKFOLDERS: u32 = 0x20;
    const FOS_FORCEFILESYSTEM: u32 = 0x40;
    const FOS_ALLOWMULTISELECT: u32 = 0x200;
    const FOS_PATHMUSTEXIST: u32 = 0x800;

    const SIGDN_FILESYSPATH: u32 = 0x8005_8000;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    const fn guid(d1: u32, d2: u16, d3: u16, d4: [u8; 8]) -> Guid {
        Guid {
            data1: d1,
            data2: d2,
            data3: d3,
            data4: d4,
        }
    }

    /// `CLSID_FileOpenDialog`
    const CLSID_FILE_OPEN_DIALOG: Guid = guid(
        0xDC1C_5A9C,
        0xE88A,
        0x4DDE,
        [0xA5, 0xA1, 0x60, 0xF8, 0x2A, 0x20, 0xAE, 0xF7],
    );
    /// `IID_IFileOpenDialog`
    const IID_IFILE_OPEN_DIALOG: Guid = guid(
        0xD57C_7288,
        0xD4AD,
        0x4768,
        [0xBE, 0x02, 0x9D, 0x96, 0x95, 0x32, 0xD9, 0x60],
    );
    /// `IID_IShellItem`
    const IID_ISHELL_ITEM: Guid = guid(
        0x4382_6D1E,
        0xE718,
        0x42EE,
        [0xBC, 0x55, 0xA1, 0xE2, 0x61, 0xC3, 0x7B, 0xFE],
    );

    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoInitializeEx(reserved: *mut c_void, coinit: u32) -> Hr;
        fn CoUninitialize();
        fn CoCreateInstance(
            rclsid: *const Guid,
            outer: *mut c_void,
            clsctx: u32,
            riid: *const Guid,
            ppv: *mut ComPtr,
        ) -> Hr;
        fn CoTaskMemFree(pv: *mut c_void);
    }

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHCreateItemFromParsingName(
            path: *const u16,
            bind_ctx: *mut c_void,
            riid: *const Guid,
            ppv: *mut ComPtr,
        ) -> Hr;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetForegroundWindow() -> Hwnd;
    }

    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    /// 按 vtable 下标调用一个 COM 方法。
    ///
    /// `$obj` 指向的对象首字段是 vtable 指针；第 `$idx` 个槽是函数指针。
    macro_rules! com_call {
        ($obj:expr, $idx:expr, $ty:ty $(, $arg:expr)*) => {{
            // 注意类型：vtable 是「函数指针数组」，要按指针宽度（8 字节）步进，
            // 不能落到 `*const c_void`（`c_void` 大小为 1，`add` 会按字节偏移）。
            let vtbl = unsafe { *($obj as *const *const *const c_void) };
            let f: $ty = unsafe { *(vtbl.add($idx) as *const $ty) };
            unsafe { f($obj $(, $arg)*) }
        }};
    }

    /// 释放一个 COM 接口（`IUnknown::Release`，vtable 下标 2）。
    fn release(obj: ComPtr) {
        if obj.is_null() {
            return;
        }
        let _ = com_call!(obj, 2, unsafe extern "system" fn(ComPtr) -> u32);
    }

    /// 持有 COM 指针并在离开作用域时 `Release`，避免提前返回时泄漏。
    struct ComGuard(ComPtr);

    impl Drop for ComGuard {
        fn drop(&mut self) {
            release(self.0);
        }
    }

    // ---- IFileOpenDialog / IModalWindow 方法（按 vtable 下标） ----------------

    fn show(dialog: ComPtr, owner: Hwnd) -> Hr {
        com_call!(
            dialog,
            3,
            unsafe extern "system" fn(ComPtr, Hwnd) -> Hr,
            owner
        )
    }

    fn set_folder(dialog: ComPtr, item: ComPtr) -> Hr {
        com_call!(
            dialog,
            12,
            unsafe extern "system" fn(ComPtr, ComPtr) -> Hr,
            item
        )
    }

    fn set_title(dialog: ComPtr, title: *const u16) -> Hr {
        com_call!(
            dialog,
            17,
            unsafe extern "system" fn(ComPtr, *const u16) -> Hr,
            title
        )
    }

    fn set_options(dialog: ComPtr, options: u32) -> Hr {
        com_call!(
            dialog,
            9,
            unsafe extern "system" fn(ComPtr, u32) -> Hr,
            options
        )
    }

    fn get_options(dialog: ComPtr, out: *mut u32) -> Hr {
        com_call!(
            dialog,
            10,
            unsafe extern "system" fn(ComPtr, *mut u32) -> Hr,
            out
        )
    }

    fn get_results(dialog: ComPtr, out: *mut ComPtr) -> Hr {
        com_call!(
            dialog,
            27,
            unsafe extern "system" fn(ComPtr, *mut ComPtr) -> Hr,
            out
        )
    }

    // ---- IShellItemArray 方法 -------------------------------------------------

    fn array_count(array: ComPtr, out: *mut u32) -> Hr {
        com_call!(
            array,
            7,
            unsafe extern "system" fn(ComPtr, *mut u32) -> Hr,
            out
        )
    }

    fn array_item_at(array: ComPtr, index: u32, out: *mut ComPtr) -> Hr {
        com_call!(
            array,
            8,
            unsafe extern "system" fn(ComPtr, u32, *mut ComPtr) -> Hr,
            index,
            out
        )
    }

    // ---- IShellItem 方法 ------------------------------------------------------

    fn item_display_name(item: ComPtr, sigdn: u32, out: *mut *mut u16) -> Hr {
        com_call!(
            item,
            5,
            unsafe extern "system" fn(ComPtr, u32, *mut *mut u16) -> Hr,
            sigdn,
            out
        )
    }

    /// 把 `CoTaskMemAlloc` 出来的 UTF-16 字符串转成 Rust `String` 并释放。
    fn take_wide(ptr: *mut u16) -> String {
        if ptr.is_null() {
            return String::new();
        }
        let text = unsafe {
            let mut len = 0usize;
            while *ptr.add(len) != 0 {
                len += 1;
            }
            let slice = std::slice::from_raw_parts(ptr, len);
            std::ffi::OsString::from_wide(slice)
                .to_string_lossy()
                .to_string()
        };
        unsafe { CoTaskMemFree(ptr as *mut c_void) };
        text
    }

    /// 在当前线程初始化 STA COM；返回 `(hr, 是否需要 CoUninitialize)`。
    fn com_init() -> Result<(), String> {
        let hr = unsafe {
            CoInitializeEx(
                ptr::null_mut(),
                COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE,
            )
        };
        if hr < 0 {
            return Err(format!("初始化 COM 失败（HRESULT 0x{:08X}）", hr as u32));
        }
        Ok(())
    }

    /// 弹窗并返回选中的文件夹路径（取消返回空数组）。
    pub fn pick(initial_dir: &str, title: &str) -> Result<Vec<String>, String> {
        com_init()?;
        let result = pick_inner(initial_dir, title);
        unsafe { CoUninitialize() };
        result
    }

    fn pick_inner(initial_dir: &str, title: &str) -> Result<Vec<String>, String> {
        let mut dialog: ComPtr = ptr::null_mut();
        let hr = unsafe {
            CoCreateInstance(
                &CLSID_FILE_OPEN_DIALOG,
                ptr::null_mut(),
                CLSCTX_ALL,
                &IID_IFILE_OPEN_DIALOG,
                &mut dialog,
            )
        };
        if hr < 0 || dialog.is_null() {
            return Err(format!(
                "创建「选择文件夹」对话框失败（HRESULT 0x{:08X}）",
                hr as u32
            ));
        }
        let _dialog = ComGuard(dialog);

        // 在系统默认选项上追加：只选文件夹、允许多选、只接受文件系统项、路径必须存在、不改变当前目录。
        let mut opts = 0u32;
        if get_options(dialog, &mut opts) < 0 {
            opts = 0;
        }
        let wanted = opts
            | FOS_PICKFOLDERS
            | FOS_FORCEFILESYSTEM
            | FOS_ALLOWMULTISELECT
            | FOS_PATHMUSTEXIST
            | FOS_NOCHANGEDIR;
        let hr = set_options(dialog, wanted);
        if hr < 0 {
            return Err(format!(
                "设置「选择文件夹」对话框选项失败（HRESULT 0x{:08X}）",
                hr as u32
            ));
        }

        let title_w = wide(title);
        let _ = set_title(dialog, title_w.as_ptr());

        // 起始目录：存在就定位过去，否则保持系统默认位置。
        let start = initial_dir.trim();
        if !start.is_empty() && paths::is_dir(start) {
            let start_w = wide(start);
            let mut folder: ComPtr = ptr::null_mut();
            let hr = unsafe {
                SHCreateItemFromParsingName(
                    start_w.as_ptr(),
                    ptr::null_mut(),
                    &IID_ISHELL_ITEM,
                    &mut folder,
                )
            };
            if hr >= 0 && !folder.is_null() {
                let _ = set_folder(dialog, folder);
                release(folder);
            }
        }

        let owner = unsafe { GetForegroundWindow() };
        let hr = show(dialog, owner);
        if hr == E_CANCELLED {
            return Ok(Vec::new());
        }
        if hr < 0 {
            return Err(format!(
                "「选择文件夹」对话框异常退出（HRESULT 0x{:08X}）",
                hr as u32
            ));
        }

        let mut array: ComPtr = ptr::null_mut();
        let hr = get_results(dialog, &mut array);
        if hr < 0 || array.is_null() {
            return Err(format!("读取选择结果失败（HRESULT 0x{:08X}）", hr as u32));
        }
        let _array = ComGuard(array);

        let mut count = 0u32;
        if array_count(array, &mut count) < 0 {
            return Ok(Vec::new());
        }
        let mut out: Vec<String> = Vec::new();
        for i in 0..count {
            let mut item: ComPtr = ptr::null_mut();
            if array_item_at(array, i, &mut item) < 0 || item.is_null() {
                continue;
            }
            let mut raw: *mut u16 = ptr::null_mut();
            let hr = item_display_name(item, SIGDN_FILESYSPATH, &mut raw);
            if hr >= 0 && !raw.is_null() {
                let path = take_wide(raw);
                if let Some(norm) = paths::normalize(&path) {
                    if !out.iter().any(|x| paths::same_path(x, &norm)) {
                        out.push(norm);
                    }
                }
            }
            release(item);
        }
        Ok(out)
    }

    /// 单测用：只验证 COM 对象能创建、选项能写入并读回（**不调用 `Show`**，避免测试卡在模态框上）。
    #[cfg(test)]
    pub fn probe_create_and_options() -> Result<(), String> {
        com_init()?;
        let result = (|| {
            let mut dialog: ComPtr = ptr::null_mut();
            let hr = unsafe {
                CoCreateInstance(
                    &CLSID_FILE_OPEN_DIALOG,
                    ptr::null_mut(),
                    CLSCTX_ALL,
                    &IID_IFILE_OPEN_DIALOG,
                    &mut dialog,
                )
            };
            if hr < 0 || dialog.is_null() {
                return Err(format!("CoCreateInstance 0x{:08X}", hr as u32));
            }
            let _dialog = ComGuard(dialog);

            let mut opts = 0u32;
            let hr = get_options(dialog, &mut opts);
            if hr < 0 {
                return Err(format!("GetOptions 0x{:08X}", hr as u32));
            }
            let wanted = opts
                | FOS_PICKFOLDERS
                | FOS_FORCEFILESYSTEM
                | FOS_ALLOWMULTISELECT
                | FOS_PATHMUSTEXIST;
            let hr = set_options(dialog, wanted);
            if hr < 0 {
                return Err(format!("SetOptions 0x{:08X}", hr as u32));
            }
            let mut got = 0u32;
            let hr = get_options(dialog, &mut got);
            if hr < 0 {
                return Err(format!("GetOptions#2 0x{:08X}", hr as u32));
            }
            if got & FOS_PICKFOLDERS == 0 || got & FOS_ALLOWMULTISELECT == 0 {
                return Err(format!("选项未生效：0x{got:08X}"));
            }
            let title = wide("选择文件夹");
            let hr = set_title(dialog, title.as_ptr());
            if hr < 0 {
                return Err(format!("SetTitle 0x{:08X}", hr as u32));
            }
            Ok(())
        })();
        unsafe { CoUninitialize() };
        result
    }
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn creates_dialog_and_applies_folder_options() {
        // 真正弹窗（`Show`）留给手工验证：模态框会卡住无头测试，这里只验证 COM 创建与选项读写。
        super::win::probe_create_and_options().expect("IFileOpenDialog 应能创建并设置选项");
    }
}
