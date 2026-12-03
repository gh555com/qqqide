# Windows 7 SP1 (x64)

qqqide still runs on Windows 7 SP1 x64 — that is the reason the Electron line is
pinned at **22.3.27**, and the reason the package carries app-local runtime DLLs in
`assets/`. It works, but a Windows 7 machine needs two OS updates before it behaves
like the rest of the supported matrix.

If either one is missing, the app can still start and still look fine — the failure
shows up later, silently. That is why this page exists.

## Supported matrix

| Platform | Supported |
| --- | --- |
| Windows 7 SP1 **x64** + the two updates below | ✅ |
| Windows 8.1 x64 | ✅ |
| Windows 10 x64 | ✅ |
| Windows 11 x64 | ✅ |
| macOS (Intel / Apple Silicon) | ✅ |
| Windows 7 x86 / Windows 8.0 / any 32-bit Windows | ❌ not built, not tested |

## The two updates

| KB | What it actually changes | Symptom when missing |
| --- | --- | --- |
| **KB3140245** | Adds TLS 1.2 to the WinHTTP protocol stack (the Windows-native HTTP client) | The launcher's HTTPS requests fail with `err=12175` (`ERROR_WINHTTP_SECURE_FAILURE`). Configuration and update checks fail; the failure is logged, not shown as a dialog, so updates simply stop arriving |
| **KB2533623** | Adds hardened DLL search-order APIs (`SetDefaultDllDirectories` / `LOAD_LIBRARY_SEARCH_*`) | Not a configuration we build or test against. The shell relies on the hardened loading path; install it rather than find out |

Both are small (≈ 1–2 MB), available from the Microsoft Update Catalog, and require
a reboot.

## What "missing KB3140245" looks like in practice

A clean Windows 7 SP1 x64 image without the update:

- the app window opens and the IDE is fully usable — the renderer's network stack
  is the browser's own (BoringSSL), not WinHTTP, so nothing in the UI breaks;
- the launcher cannot complete a TLS 1.2 handshake with the update host, so it
  degrades to its built-in defaults: no configuration refresh, no update;
- in the launcher log the only trace is a line like:

  ```
  net: fetch failed err=12175 url=…/launcher-config.json
  ```

That is the whole failure: one log line, and a product that quietly stops updating.

## How to check a machine

```bat
:: are the two updates installed?
wmic qfe list brief | findstr /i "3140245 2533623"

:: alternative, if wmic is unavailable
systeminfo | findstr /i "KB3140245 KB2533623"
```

```bat
:: which secure protocols does WinHTTP offer by default?
:: 0x00000800 = TLS 1.2, 0x00000A00 = TLS 1.1 + TLS 1.2
reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings\WinHttp" /v DefaultSecureProtocols
```

After KB3140245 is installed, `DefaultSecureProtocols` controls which protocols are
offered by default. Some machine images set it as part of the update, some do not —
if the value is absent or missing the TLS 1.2 bit, set it to `0x00000A00` and reboot.

## Notes for portable installs

- There is **no installer**. Unpack the ZIP and run `qqqide.exe` from any folder
  that the user can write to (`Program Files` is not writable by default and is a
  poor choice for a portable app).
- `Data/` next to the executable holds the user's projects' index, login state and
  logs. It travels with the folder — copying the folder to another machine carries
  the whole install with it.
- Windows 7 needs the two updates on **every** machine the folder is copied to.
  Nothing in the folder can compensate for a missing OS update.

## If it still does not start

Open an issue with the launcher log and the version string from the bottom-left
corner of the window. See the issue template for what to include.
