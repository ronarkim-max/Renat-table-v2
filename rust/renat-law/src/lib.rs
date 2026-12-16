//! The browser's half of the `law` node (V2-IMPL-77): renat-ir's compile_law and run_law behind a C ABI. Memory is
//! the module's own: the host asks for buffers (law_alloc), writes the source and the signals, and reads the outputs.
//! Laws live in a table (handles); law_free drops one. No allocation in law_run (the audio thread's call).
use renat_ir::{compile_law, run_law, Expr};
use std::cell::RefCell;

thread_local! {
    static LAWS: RefCell<Vec<Option<Expr>>> = const { RefCell::new(Vec::new()) };
    static ERR: RefCell<String> = const { RefCell::new(String::new()) };
}

#[no_mangle]
pub extern "C" fn law_alloc(bytes: usize) -> *mut u8 { let mut v = vec![0u8; bytes.max(1)]; let p = v.as_mut_ptr(); std::mem::forget(v); p }
/// # Safety
/// `p`, `bytes` as returned and given to law_alloc.
#[no_mangle]
pub unsafe extern "C" fn law_dealloc(p: *mut u8, bytes: usize) { drop(Vec::from_raw_parts(p, bytes.max(1), bytes.max(1))) }

/// Compile UTF-8 source (`len` bytes at `p`): a handle ≥ 0, or −1 (the message: law_error_len / law_error_ptr).
/// # Safety
/// `p` points to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn law_compile(p: *const u8, len: usize) -> i32 {
    let src = match std::str::from_utf8(std::slice::from_raw_parts(p, len)) { Ok(s) => s, Err(_) => { ERR.with(|e| *e.borrow_mut() = "not UTF-8".into()); return -1 } };
    match compile_law(src) {
        Ok(e) => LAWS.with(|l| { let mut l = l.borrow_mut(); l.push(Some(e)); (l.len() - 1) as i32 }),
        Err(err) => { ERR.with(|e| *e.borrow_mut() = format!("at {}: {}", err.at, err.message)); -1 }
    }
}
#[no_mangle]
pub extern "C" fn law_error_len() -> usize { ERR.with(|e| e.borrow().len()) }
#[no_mangle]
pub extern "C" fn law_error_ptr() -> *const u8 { ERR.with(|e| e.borrow().as_ptr()) }
#[no_mangle]
pub extern "C" fn law_free(h: i32) { LAWS.with(|l| if let Some(x) = l.borrow_mut().get_mut(h as usize) { *x = None }) }

/// Run `n` steps of law `h`: `s` 4·n f32, `r` 3 f32 (state, read and written), `out` 2·n f32. 0 ok, −1 no such law.
/// # Safety
/// The pointers hold the counts above.
#[no_mangle]
pub unsafe extern "C" fn law_run(h: i32, s: *const f32, n: usize, k0: f64, rate: f64, r: *mut f32, out: *mut f32) -> i32 {
    LAWS.with(|l| {
        let l = l.borrow();
        let Some(Some(e)) = l.get(h as usize) else { return -1 };
        let st = &mut *(r as *mut [f32; 3]);
        run_law(e, std::slice::from_raw_parts(s, 4 * n), n, k0, rate, st, std::slice::from_raw_parts_mut(out, 2 * n));
        0
    })
}
