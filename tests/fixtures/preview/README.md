# Preview test fixtures

These small archives are used by `tests/preview.test.js`.

- `simple.7z`, `solid.7z`, `encrypted.7z` (upstream `header-encrypted.7z`), `encrypted.rar` (upstream `rar5-encrypted.rar`) and `zipcrypto.zip` (upstream `zipcrypto-deflate.zip`) are copied from the test fixtures of [random-access-archive](https://github.com/ThaUnknown/random-access-archive) (ISC).
- `stuff.rar` is copied from the test data of [unrarit](https://github.com/greggman/unrarit) (MIT; RAR test archive).
- `demo.zip` and `many.zip` were generated for this repository with Python's `zipfile`: `demo.zip` contains Chinese text, C++ source, an unknown `.dat`, a PNG, a video placeholder, a large text file and an empty directory; `many.zip` contains 120 small text entries for the virtual-list test.
- `gbk_names.zip` was generated for this repository with raw ZIP records and GBK filenames, without the UTF-8 language encoding flag, to verify Chinese archive names are not shown as replacement characters.
- `solid_texts.7z` was generated with `7z-wasm` (7-Zip 24.09) in solid mode and contains `a.txt` and `b.txt` for the restart/seek preview test.
- `office_samples.zip` contains generated sample files for the Office/PDF preview tests: `sample.docx` (python-docx), `sample.xlsx` (openpyxl with inline strings), `shared.xlsx` (XlsxWriter with shared strings and a formula result), `sample.pptx` (python-pptx), `sample.pdf` (pypdf), plus unsupported placeholder `.doc` and `.dat` entries.

The full license texts are in [`THIRD_PARTY_NOTICES.md`](../../../THIRD_PARTY_NOTICES.md).
