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

// double precision: what the backend calls even in a float program when a function is given integer arguments (e.g.
// pow(2, 3 + int(x)) imports `_pow` f64×f64) (V2-IMPL-58: such a program failed to start in both hosts)
macro_rules! unary64 { ($($n:ident = $f:ident),*) => { $( #[no_mangle] pub extern "C" fn $n(x: f64) -> f64 { libm::$f(x) } )* } }
macro_rules! binary64 { ($($n:ident = $f:ident),*) => { $( #[no_mangle] pub extern "C" fn $n(x: f64, y: f64) -> f64 { libm::$f(x, y) } )* } }
unary64!(_acos = acos, _acosh = acosh, _asin = asin, _asinh = asinh, _atan = atan, _atanh = atanh,
         _cos = cos, _cosh = cosh, _exp = exp, _log = log, _log10 = log10, _round = round,
         _sin = sin, _sinh = sinh, _tan = tan, _tanh = tanh);
binary64!(_atan2 = atan2, _fmod = fmod, _pow = pow, _remainder = remainder);
