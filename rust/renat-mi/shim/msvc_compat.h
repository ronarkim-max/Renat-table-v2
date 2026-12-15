// Forced into every C++ file when built with MSVC (build.rs): stmlib writes GCC's __attribute__ (always_inline,
// section), which MSVC does not know. Without it the code compiles as it is.
#pragma once
#define __attribute__(x)
