# Preview test fixtures

These small archives are used by `tests/preview.test.js`.

- `simple.7z`, `solid.7z`, `encrypted.7z` (upstream `header-encrypted.7z`), `encrypted.rar` (upstream `rar5-encrypted.rar`) and `zipcrypto.zip` (upstream `zipcrypto-deflate.zip`) are copied from the test fixtures of [random-access-archive](https://github.com/ThaUnknown/random-access-archive) (ISC).
- `stuff.rar` is copied from the test data of [unrarit](https://github.com/greggman/unrarit) (MIT; RAR test archive).
- `demo.zip` and `many.zip` were generated for this repository with Python's `zipfile`: `demo.zip` contains Chinese text, C++ source, an unknown `.dat`, a PNG, a video placeholder, a large text file and an empty directory; `many.zip` contains 120 small text entries for the virtual-list test.

The full license texts are in [`THIRD_PARTY_NOTICES.md`](../../../THIRD_PARTY_NOTICES.md).
