//! Exports under the names the Faust WebAssembly backend imports from `env` (float programs). Each is libm's
//! function as is; wasm's own instructions cover sqrt, floor, ceil, rint, abs, min, max.
#![no_std]

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! { loop {} }

macro_rules! unary { ($($n:ident = $f:ident),*) => { $( #[no_mangle] pub extern "C" fn $n(x: f32) -> f32 { libm::$f(x) } )* } }
macro_rules! binary { ($($n:ident = $f:ident),*) => { $( #[no_mangle] pub extern "C" fn $n(x: f32, y: f32) -> f32 { libm::$f(x, y) } )* } }

unary!(_acosf = acosf, _acoshf = acoshf, _asinf = asinf, _asinhf = asinhf, _atanf = atanf, _atanhf = atanhf,
       _cosf = cosf, _coshf = coshf, _expf = expf, _logf = logf, _log10f = log10f, _roundf = roundf,
       _sinf = sinf, _sinhf = sinhf, _tanf = tanf, _tanhf = tanhf);
binary!(_atan2f = atan2f, _fmodf = fmodf, _powf = powf, _remainderf = remainderf);
