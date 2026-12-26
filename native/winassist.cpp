// Pangmote's Windows "assist" service: lets the authorized remote person see and use the HOST's
// secure desktop - above all the lock screen - which a normal-user process cannot touch.
//
// WHAT THIS IS, AND IS NOT. The lock screen, the logon screen and User Account Control prompts are
// drawn on Windows' "Winlogon" (secure) desktop, which only a process running as LocalSystem may open,
// capture or inject input into. This service, installed once with administrator rights, provides that
// LocalSystem reach so the remote person can:
//   - SEE the lock screen and TYPE THEIR OWN PASSWORD to unlock it (authentication is NOT bypassed:
//     the person still proves who they are, exactly as at the keyboard);
//   - SEE a UAC consent prompt;
//   - USE windows of programs running as administrator, and answer UAC prompts, from a client app that an
//     administrator of this PC has allowed (from 2026-12-26; "administrator windows" below).
// Input the HOST sends is injected ONLY while the session is LOCKED. It never reaches a UAC consent
// prompt or an administrator's window: letting the host answer "Yes" to a consent prompt would let any
// program running as the same user raise itself to administrator without the person. What reaches those
// comes from the client's own app, sealed for this helper; the host only carries it. This is enforced
// here, in the LocalSystem helper, not in the user-level host.
//
// It is the same architecture Chrome Remote Desktop, RustDesk and UltraVNC use for unattended access.
// Ordinary windows on the ordinary desktop stay the user-level host's (it captures and injects there
// itself). The service is idle until the running host asks for it.
//
// Shape:
//   winassist.exe install [<client apps>]       copy to %ProgramFiles%\Pangmote and register / stop,
//                                               unregister and delete it  (must run elevated); both also
//                                               remove the service of the program's old name (below)
//   winassist.exe uninstall
//   winassist.exe trust <client apps>           which client apps may use administrator windows (elevated;
//                                               see writeTrusted)
//   winassist.exe status                        is it installed and running
//   winassist.exe grab <file.bmp>               DEBUG: capture the current input desktop to a BMP
//                                               (run elevated to catch a secure desktop); no service
//   winassist.exe grabmon <prefix>              DEBUG: the same for every monitor, as the helper sends
//                                               them ('R'): <prefix>-<n>.bmp
//   winassist.exe                               service entry point (started by the Service Manager)
//   winassist.exe helper <sessionId>            the in-session worker the service spawns as SYSTEM
//
// The service runs from %ProgramFiles%\Pangmote (only administrators can write there): a LocalSystem
// service whose program lies in a folder the user can write to would let any program of the user replace
// it and run as SYSTEM. Its log is kept next to it for the same reason (not in ProgramData, where a user
// can plant a link where SYSTEM then writes).
//
// Built by native/build.js on the Linux build server (mingw-w64) into host/bin/winassist.exe, committed
// with its source-hash record like the DLLs, so the self-test can confirm the SYSTEM binary is exactly
// this audited source. It links nothing but Windows itself.
//
// Host <-> service <-> helper:
//   - The user-level host connects to the service's control pipe and asks for the helper ('S'); it keeps
//     that pipe open for as long as it wants the helper.
//   - A session-0 service cannot see the console session's desktops, so it only keeps one helper running
//     as LocalSystem IN the active console session (re-spawned after a session change or when it dies).
//   - The helper follows the input desktop itself (Default <-> Winlogon), creates the data pipe (it is the
//     server, first instance only, so nothing can hold that name before it), tells the host which desktop
//     has the screen and whether the session is locked, sends the secure desktop's frames (GDI), and
//     injects the input the host sends back - only while the session is locked (see above).

#define _WIN32_WINNT 0x0A00
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <sddl.h>
#include <wtsapi32.h>
#include <userenv.h>
#include <bcrypt.h>
#include <stdio.h>
#include <stdint.h>

#define SVC_NAME L"PangmoteAssist"
#define SVC_DISPLAY L"Pangmote Assist"
#define SVC_FOLDER L"Pangmote"
// Up to 0.9.x the program was called My Remote, and so were this service and its folder. Installing this one
// removes that one (they would both want the pipes below), and uninstalling removes either.
#define OLD_SVC_NAME L"MyRemoteAssist"
#define OLD_SVC_FOLDER L"MyRemote"
// The pipes keep the old name: hosts and services of either name talk to each other (a host updated by the
// app keeps using a service installed before, until the person updates it from the host window).
#define CONTROL_PIPE L"\\\\.\\pipe\\my-remote-assist"
#define DATA_PIPE L"\\\\.\\pipe\\my-remote-assist-data"
// The control pipe only asks for a helper, which is harmless: the interactive user, administrators,
// LocalSystem may use it. The data pipe (pictures of the secure desktop, keys typed into the lock screen)
// is the session's own user's only: see sessionUserSddl().
#define CONTROL_SDDL L"D:(A;;GA;;;IU)(A;;GA;;;BA)(A;;GA;;;SY)"
// The host's first message on the control pipe is 'S'; the answer is "ok" and this byte. Raise it when
// the data-pipe protocol below changes incompatibly, so a host and an installed service of different
// versions know. Additions an older host would not understand go behind a capability byte instead (the
// answer's fourth byte, which hosts that know only protocol 1 never read): ASSIST_CAPS.
#define ASSIST_PROTOCOL 1
// 'M': the helper sends every monitor ('R' frames) once the host asks for it with 'V' (from 2026-11-18).
// A service without it answers three bytes, and its helper must never be sent 'V' (it ends on any tag it
// does not know).
#define ASSIST_CAPS 'M'
// The fifth byte, 'I': the helper takes input for administrator windows from the client's own app (the messages 'H',
// 'E' and 'X' on the data pipe; from 2026-12-26).
#define ASSIST_CAPS2 'I'
// At most this many monitors, and pictures of at most 64 MB (the host's limit too).
#define MAX_MONS 16
#define MAX_FRAME_BYTES (64 * 1024 * 1024)

// The cross-compiler's wtsapi32.h (mingw-w64, GCC 10) predates WTSSessionInfoEx / WTSINFOEXW, which tell
// us whether the session is locked. Declare them here exactly as the Windows SDK does (same layout, so
// the OS fills the fields we read). Guarded in case a newer toolchain already has them.
#ifndef WTS_SESSIONSTATE_LOCK
#define WTS_SESSIONSTATE_LOCK 0
#define WTS_SESSIONSTATE_UNLOCK 1
#define WTSSessionInfoEx ((WTS_INFO_CLASS)25)
typedef struct _WTSINFOEX_LEVEL1_W {
  ULONG SessionId;
  WTS_CONNECTSTATE_CLASS SessionState;
  LONG SessionFlags;
  WCHAR WinStationName[33];
  WCHAR UserName[21];
  WCHAR DomainName[18];
  LARGE_INTEGER LogonTime;
  LARGE_INTEGER ConnectTime;
  LARGE_INTEGER DisconnectTime;
  LARGE_INTEGER LastInputTime;
  LARGE_INTEGER CurrentTime;
  DWORD IncomingBytes;
  DWORD OutgoingBytes;
  DWORD IncomingFrames;
  DWORD OutgoingFrames;
  DWORD IncomingCompressedBytes;
  DWORD OutgoingCompressedBytes;
} WTSINFOEX_LEVEL1_W;
typedef union _WTSINFOEX_LEVEL_W { WTSINFOEX_LEVEL1_W WTSInfoExLevel1; } WTSINFOEX_LEVEL_W;
typedef struct _WTSINFOEXW { DWORD Level; WTSINFOEX_LEVEL_W Data; } WTSINFOEXW;
#endif

// ---- small helpers ----------------------------------------------------------------------
// The folder this program runs from (no trailing backslash).
static bool selfDir(wchar_t* dir, DWORD cap) {
  DWORD n = GetModuleFileNameW(nullptr, dir, cap);
  if (!n || n >= cap) return false;
  wchar_t* slash = wcsrchr(dir, L'\\');
  if (!slash) return false;
  *slash = 0;
  return true;
}
#define LOG_MAX (256 * 1024)
static void logline(const char* s) { // assist.log next to the program (Program Files when installed); harmless if it cannot
  wchar_t dir[MAX_PATH];
  if (!selfDir(dir, MAX_PATH)) return;
  wchar_t path[MAX_PATH];
  _snwprintf_s(path, MAX_PATH, _TRUNCATE, L"%ls\\assist.log", dir);
  // At most LOG_MAX, and the one before it as assist.old.log.
  WIN32_FILE_ATTRIBUTE_DATA fd;
  if (GetFileAttributesExW(path, GetFileExInfoStandard, &fd) && (fd.nFileSizeHigh || fd.nFileSizeLow > LOG_MAX)) {
    wchar_t old[MAX_PATH];
    _snwprintf_s(old, MAX_PATH, _TRUNCATE, L"%ls\\assist.old.log", dir);
    MoveFileExW(path, old, MOVEFILE_REPLACE_EXISTING);
  }
  HANDLE f = CreateFileW(path, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (f == INVALID_HANDLE_VALUE) return;
  SYSTEMTIME t; GetLocalTime(&t);
  char line[600]; int k = _snprintf_s(line, sizeof line, _TRUNCATE, "%02d:%02d:%02d %s\r\n", t.wHour, t.wMinute, t.wSecond, s);
  DWORD wrote; if (k > 0) WriteFile(f, line, (DWORD)k, &wrote, nullptr);
  CloseHandle(f);
}

// Read/write exactly n bytes of the data pipe, which is opened for overlapped I/O: the reader thread
// waits for the host's input while the main thread sends pictures. On a handle without
// FILE_FLAG_OVERLAPPED, Windows runs the I/O of one file object one at a time, so the main thread's
// writes waited behind the reader's ReadFile and no state ever reached the host until it typed
// something (found in the test VM). `ev` is the calling thread's own manual-reset event.
// false on error, close or cancel (CancelIoEx).
static bool pipeIo(HANDLE h, void* buf, DWORD n, bool write, HANDLE ev) {
  DWORD done = 0;
  while (done < n) {
    OVERLAPPED ov; ZeroMemory(&ov, sizeof ov); ov.hEvent = ev; ResetEvent(ev);
    BOOL ok = write ? WriteFile(h, (const char*)buf + done, n - done, nullptr, &ov) : ReadFile(h, (char*)buf + done, n - done, nullptr, &ov);
    if (!ok && GetLastError() != ERROR_IO_PENDING) return false;
    DWORD got = 0;
    if (!GetOverlappedResult(h, &ov, &got, TRUE) || got == 0) return false;
    done += got;
  }
  return true;
}
static bool readAll(HANDLE h, void* buf, DWORD n, HANDLE ev) { return pipeIo(h, buf, n, false, ev); }
static bool writeAll(HANDLE h, const void* buf, DWORD n, HANDLE ev) { return pipeIo(h, (void*)buf, n, true, ev); }

// ---- desktop capture (GDI) --------------------------------------------------------------
// Captures the desktop the calling thread is attached to. The thread must already be on the input
// desktop (SetThreadDesktop) for a secure desktop to be caught. Returns a top-down BGRA buffer.
struct Frame { int w, h; uint8_t* bgra; };
// The rectangle (x, y, w, h) of `screen` into a top-down BGRA buffer (`reuse` when it is big enough).
static bool blit(HDC screen, int x, int y, int w, int h, Frame& out, uint8_t* reuse, int reuseCap) {
  if (w <= 0 || h <= 0 || (int64_t)w * h * 4 > MAX_FRAME_BYTES) return false;
  bool ok = false;
  HDC mem = CreateCompatibleDC(screen);
  HBITMAP bmp = CreateCompatibleBitmap(screen, w, h);
  if (mem && bmp) {
    HGDIOBJ old = SelectObject(mem, bmp);
    if (BitBlt(mem, 0, 0, w, h, screen, x, y, SRCCOPY)) {
      BITMAPINFO bi; ZeroMemory(&bi, sizeof bi);
      bi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
      bi.bmiHeader.biWidth = w; bi.bmiHeader.biHeight = -h; // top-down
      bi.bmiHeader.biPlanes = 1; bi.bmiHeader.biBitCount = 32; bi.bmiHeader.biCompression = BI_RGB;
      int need = w * h * 4;
      uint8_t* buf = (reuse && reuseCap >= need) ? reuse : (uint8_t*)malloc(need);
      if (buf && GetDIBits(mem, bmp, 0, h, buf, &bi, DIB_RGB_COLORS) == h) {
        out.w = w; out.h = h; out.bgra = buf; ok = true;
      } else if (buf && buf != reuse) free(buf);
    }
    SelectObject(mem, old);
  }
  if (bmp) DeleteObject(bmp);
  if (mem) DeleteDC(mem);
  return ok;
}
// The primary monitor (what hosts of protocol 1 without 'V' get).
static bool capture(Frame& out, uint8_t* reuse, int reuseCap) {
  HDC screen = CreateDCW(L"DISPLAY", nullptr, nullptr, nullptr);
  if (!screen) return false;
  bool ok = blit(screen, 0, 0, GetDeviceCaps(screen, HORZRES), GetDeviceCaps(screen, VERTRES), out, reuse, reuseCap);
  DeleteDC(screen);
  return ok;
}
// A rectangle of the whole virtual screen, in the coordinates EnumDisplayMonitors gives (0,0 is the
// primary's top left; physical pixels, see dpiAware).
static bool captureRect(const RECT& r, Frame& out, uint8_t* reuse, int reuseCap) {
  HDC screen = GetDC(nullptr); // the thread's desktop, all monitors
  if (!screen) return false;
  bool ok = blit(screen, r.left, r.top, r.right - r.left, r.bottom - r.top, out, reuse, reuseCap);
  ReleaseDC(nullptr, screen);
  return ok;
}
// Every monitor's rectangle, at most `cap`. -> how many
static int monitorRects(RECT* out, int cap) {
  struct Ctx { RECT* out; int cap, n; } c = { out, cap, 0 };
  EnumDisplayMonitors(nullptr, nullptr, [](HMONITOR, HDC, LPRECT r, LPARAM p) -> BOOL {
    Ctx* c = (Ctx*)p;
    if (r && c->n < c->cap) c->out[c->n++] = *r;
    return TRUE;
  }, (LPARAM)&c);
  return c.n;
}
// Real pixels on every monitor, as the host counts them (Electron's physical rectangles): per-monitor aware
// (Windows 10 1703 and later), else system aware (the primary in real pixels, as before).
typedef BOOL(WINAPI* SetDpiCtxFn)(HANDLE);
static void dpiAware() {
  SetDpiCtxFn set = (SetDpiCtxFn)GetProcAddress(GetModuleHandleW(L"user32.dll"), "SetProcessDpiAwarenessContext");
  if (!set || !set((HANDLE)(intptr_t)-4 /* DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 */)) SetProcessDPIAware();
}

// ---- the data-pipe protocol between helper and host -------------------------------------
// Every message: 1 tag byte, then a fixed little-endian body. Frames carry their pixels after the body.
//   helper -> host:
//     'S' state: u8 flags  (bit0 secure desktop, bit1 session locked, bit2 input is accepted)
//     'F' frame: u16 w, u16 h, u32 bytes, then <bytes> of top-down BGRA   (the primary monitor)
//     'R' frame of one monitor: i32 x, i32 y, u16 w, u16 h, u32 bytes, then <bytes> of top-down BGRA;
//         x, y = its top left on the virtual screen in physical pixels. Instead of 'F', once 'V' came.
//   host -> helper:
//     'V' send every monitor ('R'), from now on   (no body; any time, it shows nothing new: only sent
//         when the service's answer had ASSIST_CAPS)
//   the channel for administrator windows (only when the service's answer had ASSIST_CAPS2; each: u16 length, body):
//     host -> helper: 'H' the client app's hello, 'E' a message of the client app's, 'X' the client is gone (empty)
//     helper -> host: 'h' the answer to a hello, 'e' a message for the client app, 'x' the channel ended (empty)
//   host -> helper (only honoured while input is accepted):
//     'M' mouse: u32 flags, i32 x, i32 y, i32 data   (SendInput MOUSEINPUT; x,y are 0..65535 absolute)
//     'K' key:   u16 vk, u16 scan, u32 flags          (SendInput KEYBDINPUT)
//     'A' secure attention sequence (Ctrl+Alt+Del)    (no body)
// Before the host sends anything typed, it checks the pipe's server session (GetNamedPipeServerSessionId:
// the helper runs in the person's session, the service in session 0): a pipe of the same name made by
// someone else first would otherwise receive the password typed into the lock screen (this helper then
// fails to start, thanks to FILE_FLAG_FIRST_PIPE_INSTANCE, and logs why).
#pragma pack(push, 1)
struct MouseMsg { uint32_t flags; int32_t x, y, data; };
struct KeyMsg { uint16_t vk, scan; uint32_t flags; };
#pragma pack(pop)

typedef BOOL(WINAPI* SendInputFn)(UINT, LPINPUT, int);
typedef VOID(WINAPI* SendSASFn)(BOOL);

// Is the active console session locked? WTSINFOEX tells us; the lock state is what separates "the lock
// screen" (type the password, input allowed) from "a UAC consent prompt on the secure desktop" (view only).
static bool sessionLocked(DWORD session) {
  bool locked = false;
  LPWSTR info = nullptr; DWORD bytes = 0;
  if (WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, session, WTSSessionInfoEx, &info, &bytes) && info && bytes >= sizeof(WTSINFOEXW)) {
    WTSINFOEXW* ex = (WTSINFOEXW*)info;
    if (ex->Level == 1) {
      LONG f = ex->Data.WTSInfoExLevel1.SessionFlags;
      // Fail closed: "locked" is what lets input through, so only a clear WTS_SESSIONSTATE_LOCK counts.
      // Unknown (-1) or anything else is "not locked": a UAC prompt is then view-only, as it must be.
      // (Windows 7/2008 R2 reported the two values swapped; this program needs Windows 10 or later.)
      locked = (f == WTS_SESSIONSTATE_LOCK);
    }
  }
  if (info) WTSFreeMemory(info);
  return locked;
}

// The name of the desktop that currently has the input (e.g. "Default" or "Winlogon").
static bool inputDesktopName(wchar_t* name, DWORD cap) {
  HDESK d = OpenInputDesktop(0, FALSE, GENERIC_READ);
  if (!d) return false;
  DWORD need = 0;
  BOOL ok = GetUserObjectInformationW(d, UOI_NAME, name, cap * sizeof(wchar_t), &need);
  CloseDesktop(d);
  return ok != 0;
}

// Put the calling thread on the desktop that has the input now. Desktops are per thread: capture and
// SendInput reach only the thread's own desktop, and SendInput is refused unless that is the input
// desktop. `cur` is the handle the thread is on; the old one is closed after the switch.
static void followInputDesktop(HDESK& cur) {
  HDESK d = OpenInputDesktop(0, FALSE, GENERIC_ALL);
  if (!d) return;
  if (SetThreadDesktop(d)) { if (cur) CloseDesktop(cur); cur = d; }
  else CloseDesktop(d);
}

// Whether input the host sent may be injected at this moment: only while the session is locked (never on a UAC consent
// prompt). Puts the calling thread on the desktop that has the input, and asks again after that, so that
// nothing but the injection itself comes after the last answer.
static bool mayInject(DWORD session, HDESK& cur) {
  if (!sessionLocked(session)) return false;
  followInputDesktop(cur);
  return sessionLocked(session);
}

// The user signed in to this session (their SID as text). As SYSTEM (spawned by the service) it is the
// session's (WTSQueryUserToken needs SeTcbPrivilege, which only SYSTEM has); run by hand for a test, it is
// whoever runs it.
static bool sessionUserSid(DWORD session, wchar_t* out, size_t cap) {
  HANDLE tok = nullptr;
  if (!WTSQueryUserToken(session, &tok) && !OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &tok)) return false;
  bool ok = false;
  DWORD need = 0;
  GetTokenInformation(tok, TokenUser, nullptr, 0, &need);
  TOKEN_USER* tu = need ? (TOKEN_USER*)malloc(need) : nullptr;
  if (tu && GetTokenInformation(tok, TokenUser, tu, need, &need)) {
    LPWSTR sid = nullptr;
    if (ConvertSidToStringSidW(tu->User.Sid, &sid)) {
      wcsncpy_s(out, cap, sid, _TRUNCATE);
      LocalFree(sid);
      ok = true;
    }
  }
  free(tu);
  CloseHandle(tok);
  return ok;
}

// ---- administrator windows and UAC prompts: input from the client's own app ------------------------------
// Windows keeps the host's input (it runs as the signed-in user) out of windows of programs running as administrator
// and out of the secure desktop. This helper could reach both, but must never take the host's word for it: any program
// of the same user can pose as the host, and would become administrator by pressing "Yes" itself. So such input comes
// from the client's own app, sealed for this helper, and the host only carries the bytes:
//   - An administrator allows the client apps once, at this PC (`install`/`trust`, elevated): their public keys are in
//     trusted.txt next to this program, where only administrators can write, for the Windows account named there. This
//     PC's own key pair is in admin.key, which only SYSTEM and administrators can read.
//   - Both sides make a fresh key pair for each channel. The three P-256 agreements (fresh-fresh, the client's own with
//     our fresh one, the client's fresh one with our own) give one AES-256-GCM key per direction (HKDF-SHA256 over the
//     handshake), so only the owner of an allowed key can send, only the holder of this PC's key can read (a password
//     typed into a UAC prompt), and nothing recorded can be sent again. Messages count up; one that is missing, changed
//     or out of order ends the channel.
//   - This helper says, inside the channel, what is in front (a program above the host's level, the secure desktop),
//     with a number that changes with it. A press, a key, the wheel or text counts only with the number of what is in
//     front at that moment, looked up right before it goes in: a click meant for one window never lands on a UAC prompt
//     that came up meanwhile. On the secure desktop nothing is taken for the first SECURE_SETTLE_MS either.
//   - Presses that come too late are dropped, and what is held is let go when the channel ends or falls silent.
//   - Never while the session is locked (the lock screen has its own way, below), nor into an elevated window of
//     Pangmote's own programs.
// The other end is host/adminchan.js (the client app's side, and in Java in the Android app).
#define CHAN_MAGIC "PMA1"
#define PUB_LEN 65          // an uncompressed P-256 point: 04 | x | y
#define TAG_LEN 16
#define SEALED_MAX 4096
#define SECURE_SETTLE_MS 400
#define LATE_MS 3000
#define SILENT_RELEASE_MS 6000
#define SILENT_END_MS 20000
#define ADMIN_KEY L"admin.key"
#define ADMIN_LIST L"trusted.txt"
#define ADMIN_LIVE L"Global\\PangmoteAdminLive" // there while a channel is up: install, trust and uninstall then refuse

struct Part { const void* p; DWORD n; };
// SHA-256 of the parts one after the other, or HMAC-SHA-256 with `key`.
static bool digest(const uint8_t* key, DWORD keyLen, const Part* parts, int n, uint8_t out[32]) {
  BCRYPT_ALG_HANDLE a = nullptr; BCRYPT_HASH_HANDLE h = nullptr;
  bool ok = BCryptOpenAlgorithmProvider(&a, BCRYPT_SHA256_ALGORITHM, nullptr, key ? BCRYPT_ALG_HANDLE_HMAC_FLAG : 0) == 0 &&
            BCryptCreateHash(a, &h, nullptr, 0, (PUCHAR)key, keyLen, 0) == 0;
  for (int i = 0; ok && i < n; i++) ok = BCryptHashData(h, (PUCHAR)parts[i].p, parts[i].n, 0) == 0;
  ok = ok && BCryptFinishHash(h, out, 32, 0) == 0;
  if (h) BCryptDestroyHash(h);
  if (a) BCryptCloseAlgorithmProvider(a, 0);
  return ok;
}
#pragma pack(push, 1)
struct EcPriv { BCRYPT_ECCKEY_BLOB h; uint8_t xyd[96]; }; // x | y | d
struct EcPub { BCRYPT_ECCKEY_BLOB h; uint8_t xy[64]; };
#pragma pack(pop)
static bool newKeyPair(EcPriv& out) {
  BCRYPT_ALG_HANDLE a = nullptr; BCRYPT_KEY_HANDLE k = nullptr; ULONG n = 0;
  bool ok = BCryptOpenAlgorithmProvider(&a, BCRYPT_ECDH_P256_ALGORITHM, nullptr, 0) == 0 && BCryptGenerateKeyPair(a, &k, 256, 0) == 0 &&
            BCryptFinalizeKeyPair(k, 0) == 0 && BCryptExportKey(k, nullptr, BCRYPT_ECCPRIVATE_BLOB, (PUCHAR)&out, sizeof out, &n, 0) == 0 && n == sizeof out;
  if (k) BCryptDestroyKey(k);
  if (a) BCryptCloseAlgorithmProvider(a, 0);
  return ok;
}
static void pubOf(const EcPriv& k, uint8_t out[PUB_LEN]) { out[0] = 4; memcpy(out + 1, k.xyd, 64); }
// SHA-256 of the agreement of our key with the other side's point. Windows refuses a point that is not on the curve.
static bool agree(const EcPriv& mine, const uint8_t theirs[PUB_LEN], uint8_t out[32]) {
  if (theirs[0] != 4) return false;
  EcPub p; p.h.dwMagic = BCRYPT_ECDH_PUBLIC_P256_MAGIC; p.h.cbKey = 32; memcpy(p.xy, theirs + 1, 64);
  BCRYPT_ALG_HANDLE a = nullptr; BCRYPT_KEY_HANDLE k = nullptr, o = nullptr; BCRYPT_SECRET_HANDLE s = nullptr;
  BCryptBuffer b; b.cbBuffer = sizeof BCRYPT_SHA256_ALGORITHM; b.BufferType = KDF_HASH_ALGORITHM; b.pvBuffer = (PVOID)BCRYPT_SHA256_ALGORITHM;
  BCryptBufferDesc d; d.ulVersion = BCRYPTBUFFER_VERSION; d.cBuffers = 1; d.pBuffers = &b;
  ULONG n = 0;
  bool ok = BCryptOpenAlgorithmProvider(&a, BCRYPT_ECDH_P256_ALGORITHM, nullptr, 0) == 0 &&
            BCryptImportKeyPair(a, nullptr, BCRYPT_ECCPRIVATE_BLOB, &k, (PUCHAR)&mine, sizeof mine, 0) == 0 &&
            BCryptImportKeyPair(a, nullptr, BCRYPT_ECCPUBLIC_BLOB, &o, (PUCHAR)&p, sizeof p, 0) == 0 &&
            BCryptSecretAgreement(k, o, &s, 0) == 0 && BCryptDeriveKey(s, BCRYPT_KDF_HASH, &d, out, 32, &n, 0) == 0 && n == 32;
  if (s) BCryptDestroySecret(s);
  if (o) BCryptDestroyKey(o);
  if (k) BCryptDestroyKey(k);
  if (a) BCryptCloseAlgorithmProvider(a, 0);
  return ok;
}
// One direction of the channel: AES-256-GCM, the nonce is the number of the message.
struct Aead { BCRYPT_ALG_HANDLE alg; BCRYPT_KEY_HANDLE key; uint64_t n; };
static void aeadEnd(Aead& a) {
  if (a.key) BCryptDestroyKey(a.key);
  if (a.alg) BCryptCloseAlgorithmProvider(a.alg, 0);
  a.key = nullptr; a.alg = nullptr; a.n = 0;
}
static bool aeadBegin(Aead& a, const uint8_t key[32]) {
  aeadEnd(a);
  bool ok = BCryptOpenAlgorithmProvider(&a.alg, BCRYPT_AES_ALGORITHM, nullptr, 0) == 0 &&
            BCryptSetProperty(a.alg, BCRYPT_CHAINING_MODE, (PUCHAR)BCRYPT_CHAIN_MODE_GCM, sizeof BCRYPT_CHAIN_MODE_GCM, 0) == 0 &&
            BCryptGenerateSymmetricKey(a.alg, &a.key, nullptr, 0, (PUCHAR)key, 32, 0) == 0;
  if (!ok) aeadEnd(a);
  return ok;
}
// in -> out, `len` bytes of text; the tag follows the sealed text.
static bool aeadRun(Aead& a, bool seal, const uint8_t* in, DWORD len, uint8_t* out, uint8_t* tag) {
  if (!a.key) return false;
  uint8_t nonce[12] = {}; memcpy(nonce + 4, &a.n, 8);
  BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO m; BCRYPT_INIT_AUTH_MODE_INFO(m);
  m.pbNonce = nonce; m.cbNonce = 12; m.pbTag = tag; m.cbTag = TAG_LEN;
  ULONG n = 0;
  bool ok = (seal ? BCryptEncrypt(a.key, (PUCHAR)in, len, &m, nullptr, 0, out, len, &n, 0)
                  : BCryptDecrypt(a.key, (PUCHAR)in, len, &m, nullptr, 0, out, len, &n, 0)) == 0 && n == len;
  if (ok) a.n++;
  return ok;
}

static int unb64(const char* s, size_t len, uint8_t* out, int cap) { // base64url without padding -> bytes, -1: not that
  uint32_t v = 0; int bits = 0, n = 0;
  for (size_t i = 0; i < len; i++) {
    char c = s[i]; int d;
    if (c >= 'A' && c <= 'Z') d = c - 'A'; else if (c >= 'a' && c <= 'z') d = c - 'a' + 26; else if (c >= '0' && c <= '9') d = c - '0' + 52;
    else if (c == '-') d = 62; else if (c == '_') d = 63; else return -1;
    v = (v << 6) | d; bits += 6;
    if (bits >= 8) { bits -= 8; if (n >= cap) return -1; out[n++] = (uint8_t)(v >> bits); }
  }
  return n;
}
static void b64(const uint8_t* p, int n, char* out) { // -> base64url without padding, terminated
  const char* A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  uint32_t v = 0; int bits = 0;
  for (int i = 0; i < n; i++) { v = (v << 8) | p[i]; bits += 8; while (bits >= 6) { bits -= 6; *out++ = A[(v >> bits) & 63]; } }
  if (bits) *out++ = A[(v << (6 - bits)) & 63];
  *out = 0;
}

// Small files of this program's folder, read whole. -> bytes (free them), or null
static char* readFile(const wchar_t* path, DWORD max, DWORD& n) {
  HANDLE f = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr);
  if (f == INVALID_HANDLE_VALUE) return nullptr;
  char* b = nullptr; DWORD size = GetFileSize(f, nullptr); n = 0;
  if (size != INVALID_FILE_SIZE && size <= max && (b = (char*)malloc(size + 1))) {
    if (!ReadFile(f, b, size, &n, nullptr) || n != size) { free(b); b = nullptr; } else b[n] = 0;
  }
  CloseHandle(f);
  return b;
}
// Written beside and renamed over the old one; `sddl`: who may read and write it (null: as the folder says).
static bool writeFile(const wchar_t* path, const void* data, DWORD n, const wchar_t* sddl) {
  wchar_t tmp[MAX_PATH]; _snwprintf_s(tmp, MAX_PATH, _TRUNCATE, L"%ls.tmp", path);
  SECURITY_ATTRIBUTES sa; ZeroMemory(&sa, sizeof sa); sa.nLength = sizeof sa;
  if (sddl && !ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, &sa.lpSecurityDescriptor, nullptr)) return false;
  DeleteFileW(tmp); // CREATE_ALWAYS would keep the old one's access list
  HANDLE f = CreateFileW(tmp, GENERIC_WRITE, 0, &sa, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (sa.lpSecurityDescriptor) LocalFree(sa.lpSecurityDescriptor);
  if (f == INVALID_HANDLE_VALUE) return false;
  DWORD w = 0; bool ok = WriteFile(f, data, n, &w, nullptr) && w == n;
  CloseHandle(f);
  if (ok) ok = MoveFileExW(tmp, path, MOVEFILE_REPLACE_EXISTING) != 0;
  if (!ok) DeleteFileW(tmp);
  return ok;
}
static bool inDir(const wchar_t* dir, const wchar_t* name, wchar_t* out) { return _snwprintf_s(out, MAX_PATH, _TRUNCATE, L"%ls\\%ls", dir, name) > 0; }
static bool loadKey(const wchar_t* dir, EcPriv& k) {
  wchar_t path[MAX_PATH]; DWORD n = 0; inDir(dir, ADMIN_KEY, path);
  char* b = readFile(path, 96, n);
  bool ok = b && n == 96;
  if (ok) { k.h.dwMagic = BCRYPT_ECDH_PRIVATE_P256_MAGIC; k.h.cbKey = 32; memcpy(k.xyd, b, 96); }
  if (b) { SecureZeroMemory(b, n); free(b); }
  return ok;
}
// This PC's own key pair, made once. `own`: only for SYSTEM and administrators (a test's is its user's).
static bool ensureKey(const wchar_t* dir, EcPriv& k, bool own = true) {
  if (loadKey(dir, k)) return true;
  wchar_t path[MAX_PATH]; inDir(dir, ADMIN_KEY, path);
  return newKeyPair(k) && writeFile(path, k.xyd, 96, own ? L"D:P(A;;FA;;;SY)(A;;FA;;;BA)" : nullptr);
}
// trusted.txt, lines of text: "pangmote-trusted 1", "host <this PC's public key>", then one per client app allowed:
// "<account SID> <public key> <name>". Everyone may read it (the host window shows it): nothing in it is secret.
static bool isTrusted(const wchar_t* dir, const char* sid, const uint8_t pub[PUB_LEN]) {
  wchar_t path[MAX_PATH]; DWORD n = 0; inDir(dir, ADMIN_LIST, path);
  char* b = readFile(path, 256 * 1024, n);
  if (!b) return false;
  char key[96]; b64(pub, PUB_LEN, key);
  char want[320]; int w = _snprintf_s(want, sizeof want, _TRUNCATE, "%s %s ", sid, key);
  bool found = false;
  for (char* p = b; p && *p && !found; ) {
    found = w > 0 && strncmp(p, want, w) == 0;
    p = strchr(p, '\n'); if (p) p++;
  }
  free(b);
  return found;
}
// `payload`: base64url of "<SID>\n<public key> <name>\n...": the client apps allowed for that account from now on (none:
// nobody). Lines of other accounts stay.
static bool writeTrusted(const wchar_t* dir, const wchar_t* payload) {
  EcPriv k; if (!ensureKey(dir, k)) return false;
  uint8_t pub[PUB_LEN]; pubOf(k, pub); SecureZeroMemory(&k, sizeof k);
  char mine[96]; b64(pub, PUB_LEN, mine);
  const int MAX = 32 * 1024;
  size_t plen = payload ? wcslen(payload) : 0;
  if (plen > MAX) return false;
  char* ascii = (char*)malloc(plen + 1); uint8_t* text = (uint8_t*)malloc(MAX + 1);
  char* out = (char*)malloc(256 * 1024); size_t o = 0;
  bool ok = ascii && text && out;
  auto add = [&](const char* s, size_t n) { if (o + n < 256 * 1024) { memcpy(out + o, s, n); o += n; } else ok = false; };
  char sid[200] = "";
  char* rest = nullptr;
  if (ok) {
    for (size_t i = 0; i < plen; i++) ascii[i] = payload[i] < 128 ? (char)payload[i] : '!';
    int n = unb64(ascii, plen, text, MAX);
    ok = n >= 0;
    if (ok) {
      text[n] = 0;
      rest = strchr((char*)text, '\n');
      size_t s = rest ? (size_t)(rest - (char*)text) : 0;
      ok = s > 4 && s < sizeof sid;
      if (ok) { memcpy(sid, text, s); sid[s] = 0; rest++; for (size_t i = 0; i < s; i++) if (!strchr("S-0123456789", sid[i])) ok = false; }
    }
  }
  if (ok) {
    char head[160]; int n = _snprintf_s(head, sizeof head, _TRUNCATE, "pangmote-trusted 1\nhost %s\n", mine); add(head, n);
    wchar_t path[MAX_PATH]; DWORD on = 0; inDir(dir, ADMIN_LIST, path);
    char* old = readFile(path, 256 * 1024, on);
    size_t sl = strlen(sid);
    for (char* p = old; p && *p; ) { // other accounts' lines
      char* e = strchr(p, '\n'); size_t len = e ? (size_t)(e - p + 1) : strlen(p);
      if (strncmp(p, "S-", 2) == 0 && !(strncmp(p, sid, sl) == 0 && p[sl] == ' ')) add(p, len);
      p = e ? e + 1 : nullptr;
    }
    free(old);
    int count = 0;
    for (char* p = rest; ok && p && *p; ) {
      char* e = strchr(p, '\n'); size_t len = e ? (size_t)(e - p) : strlen(p);
      char* sp = (char*)memchr(p, ' ', len); size_t kl = sp ? (size_t)(sp - p) : len;
      uint8_t key[PUB_LEN];
      if (len) {
        ok = unb64(p, kl, key, PUB_LEN) == PUB_LEN && key[0] == 4 && ++count <= 64;
        for (size_t i = 0; i < len; i++) if ((unsigned char)p[i] < 32) p[i] = ' ';
        if (ok) { add(sid, sl); add(" ", 1); add(p, kl); add(" ", 1); if (sp) add(sp + 1, len - kl - 1); add("\n", 1); }
      }
      p = e ? e + 1 : nullptr;
    }
    if (ok) ok = writeFile(path, out, (DWORD)o, nullptr);
  }
  free(ascii); free(text); free(out);
  return ok;
}
static bool channelLive() {
  HANDLE e = OpenEventW(SYNCHRONIZE, FALSE, ADMIN_LIVE);
  if (e) CloseHandle(e);
  return e != nullptr;
}

// ---- what is in front --------------------------------------------------------------------------------------
enum { CTX_NONE = 0, CTX_ELEVATED = 1, CTX_SECURE = 2, CTX_LOCKED = 3, CTX_OWN = 4 };
enum { NO_CONTEXT = 1, NO_LATE = 2, NO_SOON = 3, NO_OWN = 4, NO_LOCKED = 5 }; // why a press was not taken
struct Ctx { int state; uint32_t id; ULONGLONG since; DWORD pid; HWND hwnd; RECT rect; wchar_t title[121]; wchar_t exe[64]; };
struct Held { uint16_t vk, scan; uint32_t flags; };
static struct {
  HANDLE pipe, writeEv; DWORD session; char sid[200];
  SendInputFn sendInput; SendSASFn sendSAS;
  volatile LONG stop, multi, up;
  DWORD hostLevel;
  // writeLock: one message on the pipe at a time. sendLock: the sealed messages' order. ctxLock: ctx. inputLock: what is
  // held, and each look-then-inject. chanLock: the channel's beginning and end. Taken in the order chanLock, inputLock,
  // ctxLock, sendLock, writeLock.
  CRITICAL_SECTION writeLock, sendLock, ctxLock, inputLock, chanLock;
  Aead rx, tx;
  Ctx ctx;
  Held held[32]; int heldN; uint32_t buttons;
  ULONGLONG heard, offAt; uint32_t off; bool offKnown;
  HANDLE live;
  bool dry; int dryState; DWORD dryPid; wchar_t dryTitle[121];
} H;

static bool pipeSend(const void* head, DWORD hn, const void* body, DWORD bn) {
  EnterCriticalSection(&H.writeLock);
  bool ok = writeAll(H.pipe, head, hn, H.writeEv) && (!bn || writeAll(H.pipe, body, bn, H.writeEv));
  LeaveCriticalSection(&H.writeLock);
  return ok;
}
static bool tagSend(char tag, const uint8_t* body, DWORD n) {
  uint8_t h[3] = { (uint8_t)tag, (uint8_t)n, (uint8_t)(n >> 8) };
  return pipeSend(h, 3, body, n);
}
static void sealedSend(const uint8_t* text, DWORD n) {
  uint8_t out[1024 + TAG_LEN];
  if (n > 1024) return;
  EnterCriticalSection(&H.sendLock);
  if (H.up && aeadRun(H.tx, true, text, n, out, out + n)) tagSend('e', out, n + TAG_LEN);
  LeaveCriticalSection(&H.sendLock);
}

// The integrity level of a process (0x2000: an ordinary program, 0x3000: administrator, 0x4000: SYSTEM), 0: cannot tell.
static DWORD processLevel(DWORD pid) {
  HANDLE p = pid ? OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid) : nullptr, t = nullptr;
  DWORD level = 0;
  if (p && OpenProcessToken(p, TOKEN_QUERY, &t)) {
    uint8_t buf[128]; DWORD n = 0;
    if (GetTokenInformation(t, TokenIntegrityLevel, buf, sizeof buf, &n)) {
      PSID sid = ((TOKEN_MANDATORY_LABEL*)buf)->Label.Sid;
      level = *GetSidSubAuthority(sid, (DWORD)(*GetSidSubAuthorityCount(sid) - 1));
    }
    CloseHandle(t);
  }
  if (p) CloseHandle(p);
  return level;
}
static void exeOf(DWORD pid, wchar_t* out, DWORD cap) {
  out[0] = 0;
  HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!p) return;
  wchar_t path[MAX_PATH * 2]; DWORD n = _countof(path);
  if (QueryFullProcessImageNameW(p, 0, path, &n)) { const wchar_t* s = wcsrchr(path, L'\\'); wcsncpy_s(out, cap, s ? s + 1 : path, _TRUNCATE); }
  CloseHandle(p);
}
static bool ownExe(const wchar_t* exe) { return !_wcsicmp(exe, L"Pangmote.exe") || !_wcsicmp(exe, L"winassist.exe") || !_wcsicmp(exe, L"MyRemote.exe"); }
// Whether a window belongs to a program above the host, which Windows keeps the host's input out of; `exe` its program.
static bool aboveHost(DWORD pid, wchar_t* exe, DWORD cap) {
  // The last one asked is kept: a window is asked about many times a second.
  static __thread DWORD lastPid = 0; static __thread bool last = false; static __thread wchar_t lastExe[64]; static __thread ULONGLONG at = 0;
  ULONGLONG now = GetTickCount64();
  if (pid != lastPid || now - at > 1000) { lastPid = pid; at = now; last = processLevel(pid) > H.hostLevel; lastExe[0] = 0; if (last) exeOf(pid, lastExe, 64); }
  if (exe) wcsncpy_s(exe, cap, lastExe, _TRUNCATE);
  return last;
}
static void tellContext(const Ctx& c) {
  uint8_t m[1024]; DWORD n = 0;
  m[n++] = 1; m[n++] = (uint8_t)c.state;
  memcpy(m + n, &c.id, 4); n += 4;
  int32_t r[4] = { (int32_t)c.rect.left, (int32_t)c.rect.top, (int32_t)(c.rect.right - c.rect.left), (int32_t)(c.rect.bottom - c.rect.top) };
  memcpy(m + n, r, 16); n += 16;
  const wchar_t* s[2] = { c.title, c.exe };
  for (int i = 0; i < 2; i++) {
    int k = WideCharToMultiByte(CP_UTF8, 0, s[i], -1, (char*)m + n + 2, 400, nullptr, nullptr);
    k = k > 0 ? k - 1 : 0;
    m[n] = (uint8_t)k; m[n + 1] = (uint8_t)(k >> 8); n += 2 + k;
  }
  sealedSend(m, n);
}
// What is in front now, from the calling thread, which is put on the desktop that has the input. Tells the client when it
// changed (`always`: in any case). -> a copy
static Ctx look(HDESK& desk, bool always = false) {
  Ctx c; ZeroMemory(&c, sizeof c);
  bool unsure = false;
  if (H.dry) {
    c.state = H.dryState; c.pid = H.dryPid; wcscpy_s(c.title, 121, H.dryTitle);
  } else {
    followInputDesktop(desk);
    wchar_t dn[128];
    if (sessionLocked(H.session) || !inputDesktopName(dn, 128)) c.state = CTX_LOCKED; // cannot tell: as locked, nothing goes in
    else if (_wcsicmp(dn, L"Default") != 0) c.state = CTX_SECURE;
    else {
      c.hwnd = GetForegroundWindow();
      if (c.hwnd) GetWindowThreadProcessId(c.hwnd, &c.pid);
      else unsure = true; // between two windows
      if (c.pid && aboveHost(c.pid, c.exe, 64)) {
        c.state = ownExe(c.exe) ? CTX_OWN : CTX_ELEVATED;
        GetWindowRect(c.hwnd, &c.rect);
        InternalGetWindowText(c.hwnd, c.title, 121);
      } else { c.pid = 0; c.hwnd = nullptr; c.exe[0] = 0; }
    }
  }
  EnterCriticalSection(&H.ctxLock);
  ULONGLONG now = GetTickCount64();
  static ULONGLONG unsureAt = 0;
  if (!unsure) unsureAt = 0; else if (!unsureAt) unsureAt = now;
  if (unsure && now - unsureAt < 200 && H.ctx.state == CTX_ELEVATED) { Ctx k = H.ctx; LeaveCriticalSection(&H.ctxLock); return k; }
  // A new number with another kind of thing in front or another program's window; the same program's next window (a
  // dialog, an installer's next step) keeps it.
  bool other = c.state != H.ctx.state || c.pid != H.ctx.pid;
  bool changed = other || c.hwnd != H.ctx.hwnd || wcscmp(c.title, H.ctx.title) != 0;
  c.id = other ? H.ctx.id + 1 : H.ctx.id;
  c.since = other ? now : H.ctx.since;
  H.ctx = c;
  if (changed || always) tellContext(c);
  LeaveCriticalSection(&H.ctxLock);
  return c;
}

// ---- injecting -----------------------------------------------------------------------------------------------
#define MOUSE_PRESS (MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_RIGHTDOWN | MOUSEEVENTF_MIDDLEDOWN | MOUSEEVENTF_XDOWN | MOUSEEVENTF_WHEEL | MOUSEEVENTF_HWHEEL)
#define MOUSE_ALL (MOUSEEVENTF_MOVE | MOUSE_PRESS | MOUSEEVENTF_LEFTUP | MOUSEEVENTF_RIGHTUP | MOUSEEVENTF_MIDDLEUP | MOUSEEVENTF_XUP)
#define KEY_ALL (KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP | KEYEVENTF_UNICODE | KEYEVENTF_SCANCODE)
static void put(INPUT* in, int n) {
  if (H.dry) {
    for (int i = 0; i < n; i++) {
      if (in[i].type == INPUT_MOUSE) printf("mouse %lx %ld %ld %ld\n", in[i].mi.dwFlags, in[i].mi.dx, in[i].mi.dy, (long)(int32_t)in[i].mi.mouseData);
      else printf("key %x %x %lx\n", in[i].ki.wVk, in[i].ki.wScan, in[i].ki.dwFlags);
    }
    fflush(stdout);
  } else if (H.sendInput) H.sendInput((UINT)n, in, sizeof(INPUT));
}
// Keeps count of what is down (inputLock held).
static void track(const INPUT& in) {
  if (in.type == INPUT_MOUSE) {
    const DWORD f = in.mi.dwFlags, x = in.mi.mouseData == 2 ? 16 : 8;
    if (f & MOUSEEVENTF_LEFTDOWN) H.buttons |= 1;
    if (f & MOUSEEVENTF_RIGHTDOWN) H.buttons |= 2;
    if (f & MOUSEEVENTF_MIDDLEDOWN) H.buttons |= 4;
    if (f & MOUSEEVENTF_XDOWN) H.buttons |= x;
    if (f & MOUSEEVENTF_LEFTUP) H.buttons &= ~1u;
    if (f & MOUSEEVENTF_RIGHTUP) H.buttons &= ~2u;
    if (f & MOUSEEVENTF_MIDDLEUP) H.buttons &= ~4u;
    if (f & MOUSEEVENTF_XUP) H.buttons &= ~x;
    return;
  }
  if (in.ki.dwFlags & KEYEVENTF_UNICODE) return; // typed characters come with their release
  const Held h = { in.ki.wVk, in.ki.wScan, in.ki.dwFlags & ~(DWORD)KEYEVENTF_KEYUP };
  int at = -1;
  for (int i = 0; i < H.heldN; i++) if (H.held[i].vk == h.vk && H.held[i].scan == h.scan && H.held[i].flags == h.flags) at = i;
  if (in.ki.dwFlags & KEYEVENTF_KEYUP) { if (at >= 0) H.held[at] = H.held[--H.heldN]; }
  else if (at < 0 && H.heldN < 32) H.held[H.heldN++] = h;
}
static void releaseHeld(HDESK& desk) {
  EnterCriticalSection(&H.inputLock);
  if (H.heldN || H.buttons) {
    if (!H.dry) followInputDesktop(desk);
    INPUT in[48]; int n = 0; ZeroMemory(in, sizeof in);
    // Alt or the Windows key let go alone opens a menu: a key without a meaning in between (as host/platform/win32.js).
    in[n].type = INPUT_KEYBOARD; in[n++].ki.wVk = 0xE8;
    in[n].type = INPUT_KEYBOARD; in[n].ki.wVk = 0xE8; in[n++].ki.dwFlags = KEYEVENTF_KEYUP;
    for (int i = 0; i < H.heldN; i++, n++) { in[n].type = INPUT_KEYBOARD; in[n].ki.wVk = H.held[i].vk; in[n].ki.wScan = H.held[i].scan; in[n].ki.dwFlags = H.held[i].flags | KEYEVENTF_KEYUP; }
    const DWORD up[5] = { MOUSEEVENTF_LEFTUP, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_XUP, MOUSEEVENTF_XUP };
    for (int b = 0; b < 5; b++) if (H.buttons & (1u << b)) { in[n].type = INPUT_MOUSE; in[n].mi.dwFlags = up[b]; in[n++].mi.mouseData = b == 3 ? 1 : b == 4 ? 2 : 0; }
    put(in, n);
    H.heldN = 0; H.buttons = 0;
  }
  LeaveCriticalSection(&H.inputLock);
}
static void refused(uint8_t why, uint32_t id) { uint8_t m[6] = { 2, why }; memcpy(m + 2, &id, 4); sealedSend(m, 6); }
// Records as on the pipe ('M' and 'K' with their bodies, mouse positions in physical pixels), all or nothing.
static void adminInput(const uint8_t* p, DWORD n, bool late, HDESK& desk) {
  if (n < 4) return;
  uint32_t id; memcpy(&id, p, 4); p += 4; n -= 4;
  static INPUT in[512]; int k = 0; // the reader thread's only
  bool press = false; POINT at = { 0, 0 }; bool placed = false;
  const int vx = GetSystemMetrics(SM_XVIRTUALSCREEN), vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
  const int vw = GetSystemMetrics(SM_CXVIRTUALSCREEN), vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
  while (n && k < 512) {
    ZeroMemory(&in[k], sizeof in[k]);
    if (p[0] == 'M' && n >= 1 + sizeof(MouseMsg)) {
      MouseMsg m; memcpy(&m, p + 1, sizeof m); p += 1 + sizeof m; n -= 1 + sizeof m;
      in[k].type = INPUT_MOUSE; in[k].mi.dwFlags = m.flags & MOUSE_ALL; in[k].mi.mouseData = (DWORD)m.data;
      if (m.flags & MOUSEEVENTF_MOVE) {
        at.x = m.x; at.y = m.y; placed = true;
        in[k].mi.dwFlags |= MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        in[k].mi.dx = MulDiv(m.x - vx, 65535, vw > 1 ? vw - 1 : 1); in[k].mi.dy = MulDiv(m.y - vy, 65535, vh > 1 ? vh - 1 : 1);
      }
      if (m.flags & MOUSE_PRESS) press = true;
    } else if (p[0] == 'K' && n >= 1 + sizeof(KeyMsg)) {
      KeyMsg m; memcpy(&m, p + 1, sizeof m); p += 1 + sizeof m; n -= 1 + sizeof m;
      in[k].type = INPUT_KEYBOARD; in[k].ki.wVk = m.vk; in[k].ki.wScan = m.scan; in[k].ki.dwFlags = m.flags & KEY_ALL;
      if (!(m.flags & KEYEVENTF_KEYUP)) press = true;
    } else return;
    k++;
  }
  if (!k || n) return;
  EnterCriticalSection(&H.inputLock);
  // Asked now, right before the injection, never earlier (see mayInject): what is in front may have changed since the
  // client pressed. An ordinary window in front takes the press whatever its number says: the host could do the same.
  Ctx c = look(desk);
  uint8_t no = 0;
  if (press) {
    if (c.state == CTX_LOCKED) no = NO_LOCKED;
    else if (c.state == CTX_OWN) no = NO_OWN;
    else if (late) no = NO_LATE;
    else if (c.state != CTX_NONE && c.id != id) no = NO_CONTEXT;
    else if (c.state == CTX_SECURE && GetTickCount64() - c.since < SECURE_SETTLE_MS) no = NO_SOON;
    else if (!H.dry && placed && c.state != CTX_SECURE) { // an elevated window of Pangmote's own behind the one in front
      HWND w = WindowFromPoint(at); DWORD pid = 0; wchar_t exe[64];
      if (w) GetWindowThreadProcessId(w, &pid);
      if (pid && aboveHost(pid, exe, 64) && ownExe(exe)) no = NO_OWN;
    }
  }
  if (!no) { put(in, k); for (int i = 0; i < k; i++) track(in[i]); }
  LeaveCriticalSection(&H.inputLock);
  if (no) refused(no, c.id);
}

// ---- the channel ----------------------------------------------------------------------------------------------
static void channelEnd(const char* why, HDESK& desk) {
  EnterCriticalSection(&H.chanLock);
  if (!InterlockedExchange(&H.up, 0)) { LeaveCriticalSection(&H.chanLock); return; }
  releaseHeld(desk);
  EnterCriticalSection(&H.sendLock);
  aeadEnd(H.tx);
  LeaveCriticalSection(&H.sendLock);
  if (H.live) { CloseHandle(H.live); H.live = nullptr; }
  char m[120]; _snprintf_s(m, sizeof m, _TRUNCATE, "helper: the client's channel ended (%s)", why); logline(m);
  LeaveCriticalSection(&H.chanLock);
}
// The client app's hello: magic | its public key | a fresh one. -> answer: magic | 0 | our public key | a fresh one, or
// magic | why not (1: this app is not allowed here, 2: no key here, 3: not a hello, 4: the host runs as administrator itself).
static void channelBegin(const uint8_t* m, DWORD n, HDESK& desk) {
  channelEnd("a new one", desk);
  aeadEnd(H.rx);
  uint8_t ans[5 + 2 * PUB_LEN]; memcpy(ans, CHAN_MAGIC, 4); ans[4] = 3;
  wchar_t dir[MAX_PATH]; EcPriv mine, fresh; ZeroMemory(&mine, sizeof mine); ZeroMemory(&fresh, sizeof fresh);
  if (n == 4 + 2 * PUB_LEN && memcmp(m, CHAN_MAGIC, 4) == 0) {
    const uint8_t *who = m + 4, *eph = m + 4 + PUB_LEN;
    uint8_t k[96], salt[32], prk[32], one = 1, down[32], upk[32];
    if (H.hostLevel >= 0x3000 && !H.dry) ans[4] = 4;
    else if (!selfDir(dir, MAX_PATH) || !(H.dry ? ensureKey(dir, mine, false) : loadKey(dir, mine))) ans[4] = 2;
    else if (!isTrusted(dir, H.sid, who)) ans[4] = 1;
    else if (newKeyPair(fresh) && agree(fresh, eph, k) && agree(fresh, who, k + 32) && agree(mine, eph, k + 64)) {
      ans[4] = 0; pubOf(mine, ans + 5); pubOf(fresh, ans + 5 + PUB_LEN);
      const char label[] = "pangmote-admin-v1", c2h[] = "pangmote admin c2h", h2c[] = "pangmote admin h2c";
      Part t[3] = { { label, sizeof label - 1 }, { m, n }, { ans, sizeof ans } }, i = { k, 96 };
      Part a[2] = { { c2h, sizeof c2h - 1 }, { &one, 1 } }, b[2] = { { h2c, sizeof h2c - 1 }, { &one, 1 } };
      bool ok = digest(nullptr, 0, t, 3, salt) && digest(salt, 32, &i, 1, prk) && digest(prk, 32, a, 2, upk) && digest(prk, 32, b, 2, down);
      EnterCriticalSection(&H.sendLock);
      ok = ok && aeadBegin(H.rx, upk) && aeadBegin(H.tx, down);
      LeaveCriticalSection(&H.sendLock);
      if (!ok) { ans[4] = 2; aeadEnd(H.rx); }
    }
    SecureZeroMemory(k, sizeof k); SecureZeroMemory(prk, sizeof prk); SecureZeroMemory(upk, sizeof upk); SecureZeroMemory(down, sizeof down);
  }
  SecureZeroMemory(&mine, sizeof mine); SecureZeroMemory(&fresh, sizeof fresh);
  tagSend('h', ans, ans[4] ? 5 : sizeof ans);
  if (ans[4]) { char s[80]; _snprintf_s(s, sizeof s, _TRUNCATE, "helper: a client's channel was refused (%d)", ans[4]); logline(s); return; }
  H.heard = GetTickCount64(); H.offKnown = false; H.offAt = H.heard;
  if (!H.dry) H.live = CreateEventW(nullptr, TRUE, TRUE, ADMIN_LIVE);
  InterlockedExchange(&H.up, 1);
  logline("helper: a client's channel for administrator windows is up");
  look(desk, true);
}
static void channelHello(const uint8_t* m, DWORD n, HDESK& desk) {
  EnterCriticalSection(&H.chanLock);
  channelBegin(m, n, desk);
  LeaveCriticalSection(&H.chanLock);
}
// A sealed message: type, the client's clock (ms), then the body. 1: input, 2: still here, 3: let go of everything.
static void channelMessage(const uint8_t* m, DWORD n, HDESK& desk) {
  static uint8_t text[SEALED_MAX]; // the reader thread's only
  if (!H.up) return;
  if (n < TAG_LEN + 5 || !aeadRun(H.rx, false, m, n - TAG_LEN, text, (uint8_t*)m + n - TAG_LEN)) {
    channelEnd("a message that is not the client's", desk);
    tagSend('x', nullptr, 0);
    return;
  }
  n -= TAG_LEN;
  // How late it is against the quickest one so far; that one is let go of slowly (a millisecond a second), since two
  // clocks drift apart. Clocks and differences wrap around at 32 bits.
  ULONGLONG now = GetTickCount64(); uint32_t t; memcpy(&t, text + 1, 4);
  const uint32_t off = (uint32_t)now - t;
  if (!H.offKnown) { H.off = off; H.offKnown = true; H.offAt = now; }
  else {
    const uint32_t s = (uint32_t)((now - H.offAt) / 1000);
    H.off += s; H.offAt += (ULONGLONG)s * 1000;
    if ((int32_t)(off - H.off) < 0) H.off = off;
  }
  H.heard = now;
  if (text[0] == 1) adminInput(text + 5, n - 5, (int32_t)(off - H.off) > LATE_MS, desk);
  else if (text[0] == 3) releaseHeld(desk);
  SecureZeroMemory(text, n);
}
static DWORD WINAPI watchFront(LPVOID) {
  HDESK desk = nullptr;
  while (!H.stop) {
    Sleep(H.up ? 40 : 250);
    if (!H.up || H.stop) continue;
    look(desk);
    ULONGLONG silent = GetTickCount64() - H.heard;
    if ((int64_t)silent > SILENT_END_MS) { channelEnd("silent", desk); tagSend('x', nullptr, 0); }
    else if ((int64_t)silent > SILENT_RELEASE_MS) releaseHeld(desk);
  }
  if (desk) CloseDesktop(desk);
  return 0;
}

// Whether this process is LocalSystem, as the service and its helper are.
static bool isSystem() {
  HANDLE t = nullptr; uint8_t buf[256]; DWORD n = 0; bool yes = true; // cannot tell: as if it were
  if (OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &t)) {
    if (GetTokenInformation(t, TokenUser, buf, sizeof buf, &n)) yes = IsWellKnownSid(((TOKEN_USER*)buf)->User.Sid, WinLocalSystemSid) != 0;
    CloseHandle(t);
  }
  return yes;
}
// release/test-admin.js: `dry` lines on stdin say what is in front ("ctx <state> <pid> <title>"), nothing is injected (it
// is printed), the keys and the list are the ones next to this program. Never as LocalSystem (wmain).
static DWORD WINAPI dryRead(LPVOID) {
  char line[400];
  while (fgets(line, sizeof line, stdin)) {
    int state = 0; unsigned pid = 0; int at = 0;
    if (sscanf(line, "ctx %d %u %n", &state, &pid, &at) >= 2) {
      EnterCriticalSection(&H.ctxLock);
      line[strcspn(line, "\r\n")] = 0;
      MultiByteToWideChar(CP_UTF8, 0, line + at, -1, H.dryTitle, 121);
      H.dryState = state; H.dryPid = pid;
      LeaveCriticalSection(&H.ctxLock);
    }
  }
  return 0;
}

// ---- the helper: runs as SYSTEM in the console session, follows the input desktop ------------------
static int runHelper(DWORD session, const wchar_t* pipeName = DATA_PIPE, bool dry = false) {
  // Real pixels, not the 96-dpi picture Windows gives a program that does not say it knows about scaling.
  dpiAware();
  // Pin this thread to the input desktop so capture reaches the secure desktop.
  HDESK input = nullptr;
  followInputDesktop(input);

  HMODULE u32 = GetModuleHandleW(L"user32.dll");
  SendInputFn sendInput = (SendInputFn)GetProcAddress(u32, "SendInput");
  HMODULE sas = LoadLibraryW(L"sas.dll");
  SendSASFn sendSAS = sas ? (SendSASFn)GetProcAddress(sas, "SendSAS") : nullptr;

  // The helper owns the data pipe (SYSTEM), with a security descriptor that lets the person's host
  // connect; the host is the client. A fresh instance each time the service re-spawns the helper.
  // FIRST_PIPE_INSTANCE: if any other program already holds this name, fail instead of sharing it (the
  // host must never send a lock-screen password to a pipe someone else made). Byte mode: the reader takes
  // a message apart field by field, which a message-mode pipe answers with ERROR_MORE_DATA.
  // Only this session's user (and LocalSystem) may connect: another account on this PC (fast user
  // switching) must not see the lock screen or receive the password typed into it.
  wchar_t sid[200], sddl[256];
  const bool known = sessionUserSid(session, sid, 200);
  if (known) _snwprintf_s(sddl, 256, _TRUNCATE, L"D:P(A;;GA;;;SY)(A;;GA;;;%ls)", sid); else wcscpy_s(sddl, 256, L"D:P(A;;GA;;;SY)");
  SECURITY_ATTRIBUTES sa; ZeroMemory(&sa, sizeof sa); sa.nLength = sizeof sa;
  ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, &sa.lpSecurityDescriptor, nullptr);
  HANDLE pipe = CreateNamedPipeW(pipeName, PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED,
                                 PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 1, 1 << 20, 1 << 20, 0, &sa);
  if (sa.lpSecurityDescriptor) LocalFree(sa.lpSecurityDescriptor);
  if (pipe == INVALID_HANDLE_VALUE) { char m[80]; _snprintf_s(m, sizeof m, _TRUNCATE, "helper: could not create the data pipe (%lu)", GetLastError()); logline(m); return 1; }
  logline("helper: waiting for the host");
  // Wait for the host to connect (the service ends this process when the host lets go of the control pipe).
  HANDLE wev = CreateEventW(nullptr, TRUE, FALSE, nullptr); // the main thread's (connect, then writes)
  BOOL connected = FALSE;
  {
    OVERLAPPED cov; ZeroMemory(&cov, sizeof cov); cov.hEvent = wev;
    if (ConnectNamedPipe(pipe, &cov)) connected = TRUE;
    else if (GetLastError() == ERROR_PIPE_CONNECTED) connected = TRUE;
    else if (GetLastError() == ERROR_IO_PENDING) { DWORD n; connected = GetOverlappedResult(pipe, &cov, &n, TRUE); }
  }
  if (!connected) { CloseHandle(wev); CloseHandle(pipe); logline("helper: no host connected"); return 1; }
  logline("helper: host connected");

  // A thread reads input from the host and injects it; the main thread captures and sends frames; a third one follows
  // what is in front while a client's channel for administrator windows is up.
  H.pipe = pipe; H.writeEv = wev; H.session = session; H.sendInput = sendInput; H.sendSAS = sendSAS; H.dry = dry;
  if (known) for (int i = 0; i < 199 && sid[i]; i++) H.sid[i] = (char)sid[i]; else strcpy_s(H.sid, 200, "-");
  InitializeCriticalSection(&H.writeLock); InitializeCriticalSection(&H.sendLock); if (!dry) InitializeCriticalSection(&H.ctxLock);
  InitializeCriticalSection(&H.inputLock); InitializeCriticalSection(&H.chanLock);
  // The host's own level: windows above it are the ones Windows keeps its input out of.
  ULONG hostPid = 0; if (GetNamedPipeClientProcessId(pipe, &hostPid)) H.hostLevel = processLevel(hostPid);
  if (!H.hostLevel) H.hostLevel = 0x2000;
  HANDLE watcher = CreateThread(nullptr, 0, watchFront, nullptr, 0, nullptr);
  HANDLE reader = CreateThread(nullptr, 0, [](LPVOID) -> DWORD {
    auto* s = &H;
    HDESK mine = nullptr; // this thread's own desktop: a new thread starts on the process's, not the input one
    HANDLE rev = CreateEventW(nullptr, TRUE, FALSE, nullptr); // this thread's own, for its reads
    uint8_t tag;
    while (!s->stop && rev && readAll(s->pipe, &tag, 1, rev)) {
      // The whole message is read first; whether it may go in is asked right before the injection (mayInject),
      // never earlier.
      INPUT in; ZeroMemory(&in, sizeof in);
      if (tag == 'M') {
        MouseMsg m; if (!readAll(s->pipe, &m, sizeof m, rev)) break;
        in.type = INPUT_MOUSE; in.mi.dwFlags = m.flags; in.mi.dx = m.x; in.mi.dy = m.y; in.mi.mouseData = m.data;
        if (s->sendInput && mayInject(s->session, mine)) s->sendInput(1, &in, sizeof in);
      } else if (tag == 'K') {
        KeyMsg k; if (!readAll(s->pipe, &k, sizeof k, rev)) break;
        in.type = INPUT_KEYBOARD; in.ki.wVk = k.vk; in.ki.wScan = k.scan; in.ki.dwFlags = k.flags;
        if (s->sendInput && mayInject(s->session, mine)) s->sendInput(1, &in, sizeof in);
      } else if (tag == 'A') {
        if (s->sendSAS && mayInject(s->session, mine)) s->sendSAS(FALSE);
      } else if (tag == 'V') {
        InterlockedExchange(&s->multi, 1); // every monitor from now on (pictures only: nothing to allow)
      } else if (tag == 'H' || tag == 'E' || tag == 'X') {
        static uint8_t body[SEALED_MAX]; // this thread's only
        uint16_t len; if (!readAll(s->pipe, &len, 2, rev) || len > sizeof body || (len && !readAll(s->pipe, body, len, rev))) break;
        if (tag == 'H') channelHello(body, len, mine);
        else if (tag == 'E') channelMessage(body, len, mine);
        else channelEnd("the client left", mine);
      } else break;
    }
    channelEnd("the host is gone", mine); // lets go of what is held
    s->stop = 1;
    if (rev) CloseHandle(rev);
    if (mine) CloseDesktop(mine);
    return 0;
  }, nullptr, 0, nullptr);
  auto& sh = H;

  uint8_t* buf = nullptr; int cap = 0, lastW = 0, lastH = 0; uint8_t lastState = 0xff;
  uint8_t* prev = nullptr; int prevCap = 0;
  // Every monitor ('V'): its rectangle and the last picture sent of it (mlen 0: send it again).
  RECT mrect[MAX_MONS]; int mons = 0;
  uint8_t* mprev[MAX_MONS] = {}; int mcap[MAX_MONS] = {}, mlen[MAX_MONS] = {};
  int tick = 0;
  while (!sh.stop) {
    // Keep following the input desktop (Default <-> Winlogon).
    followInputDesktop(input);

    bool secure = false; wchar_t dn[128];
    if (inputDesktopName(dn, 128)) secure = (_wcsicmp(dn, L"Default") != 0);
    bool locked = sessionLocked(session);
    uint8_t state = (secure ? 1 : 0) | (locked ? 2 : 0) | ((secure && locked) ? 4 : 0);
    if (state != lastState) {
      uint8_t hdr[2] = { 'S', state }; if (!pipeSend(hdr, 2, nullptr, 0)) break;
      lastState = state; lastW = lastH = 0;
      for (int k = 0; k < MAX_MONS; k++) mlen[k] = 0;
    }

    // Only a secure desktop is this helper's to send; on the ordinary desktop the host captures itself.
    Frame f;
    if (!secure) { Sleep(150); tick++; continue; }
    if (sh.multi) {
      // Every monitor, each sent when it changed (the lock screen's password box is on one of them, its
      // clock changes once a minute) and an unchanged one every 3 s. A new arrangement: all of them again.
      RECT r[MAX_MONS]; int n = monitorRects(r, MAX_MONS);
      if (n != mons || memcmp(r, mrect, n * sizeof(RECT)) != 0) {
        mons = n; memcpy(mrect, r, n * sizeof(RECT));
        for (int k = 0; k < MAX_MONS; k++) mlen[k] = 0;
      }
      bool broken = false;
      for (int k = 0; k < mons && !sh.stop; k++) {
        if (!captureRect(mrect[k], f, buf, cap)) continue;
        if (f.bgra != buf) { free(buf); buf = f.bgra; cap = f.w * f.h * 4; }
        int bytes = f.w * f.h * 4;
        bool changed = mlen[k] != bytes || memcmp(mprev[k], buf, bytes) != 0;
        if (!changed && (tick % 30) != 0) continue;
        uint8_t hdr[17]; hdr[0] = 'R';
        *(int32_t*)(hdr + 1) = (int32_t)mrect[k].left; *(int32_t*)(hdr + 5) = (int32_t)mrect[k].top;
        *(uint16_t*)(hdr + 9) = (uint16_t)f.w; *(uint16_t*)(hdr + 11) = (uint16_t)f.h; *(uint32_t*)(hdr + 13) = (uint32_t)bytes;
        if (!pipeSend(hdr, 17, buf, (DWORD)bytes)) { broken = true; break; }
        if (mcap[k] < bytes) { free(mprev[k]); mprev[k] = (uint8_t*)malloc(bytes); mcap[k] = mprev[k] ? bytes : 0; }
        if (mprev[k]) { memcpy(mprev[k], buf, bytes); mlen[k] = bytes; } else mlen[k] = 0;
      }
      if (broken) break;
    } else if (capture(f, buf, cap)) {
      if (f.bgra != buf) { free(buf); buf = f.bgra; cap = f.w * f.h * 4; }
      int bytes = f.w * f.h * 4;
      bool changed = (f.w != lastW || f.h != lastH) || !prev || memcmp(prev, buf, bytes) != 0;
      // Send a changed frame at once; an unchanged one about once a second so a late connection catches up.
      if (changed || (tick % 10) == 0) {
        uint8_t hdr[9]; hdr[0] = 'F';
        *(uint16_t*)(hdr + 1) = (uint16_t)f.w; *(uint16_t*)(hdr + 3) = (uint16_t)f.h; *(uint32_t*)(hdr + 5) = (uint32_t)bytes;
        if (!pipeSend(hdr, 9, buf, (DWORD)bytes)) break;
        if (prevCap < bytes) { free(prev); prev = (uint8_t*)malloc(bytes); prevCap = prev ? bytes : 0; }
        if (prev) memcpy(prev, buf, bytes);
        lastW = f.w; lastH = f.h;
      }
    }
    tick++;
    Sleep(100); // about 10 frames a second; the secure desktop barely moves
  }
  sh.stop = 1;
  CancelIoEx(pipe, nullptr); // the reader's pending read ends with an error and the thread returns
  if (reader) { WaitForSingleObject(reader, 2000); CloseHandle(reader); }
  if (watcher) { WaitForSingleObject(watcher, 2000); CloseHandle(watcher); }
  free(buf); free(prev);
  for (int k = 0; k < MAX_MONS; k++) free(mprev[k]);
  CloseHandle(wev);
  CloseHandle(pipe);
  if (input) CloseDesktop(input);
  logline("helper: host gone");
  return 0;
}

// ---- the service: follow the input desktop, keep a helper on any secure one -------------------------
static SERVICE_STATUS_HANDLE g_statusHandle = nullptr;
static SERVICE_STATUS g_status = {};
static volatile LONG g_stop = 0;
static HANDLE g_stopEvent = nullptr; // set with g_stop: ends every wait on the control pipe

static void setState(DWORD state) {
  g_status.dwServiceType = SERVICE_WIN32_OWN_PROCESS;
  g_status.dwCurrentState = state;
  g_status.dwControlsAccepted = (state == SERVICE_RUNNING) ? SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN : 0;
  g_status.dwWin32ExitCode = NO_ERROR;
  g_status.dwWaitHint = 3000;
  if (g_statusHandle) SetServiceStatus(g_statusHandle, &g_status);
}

// A token for the active console session's user, LocalSystem but placed in that session, to launch the
// helper there. (The helper must run in the user's session to reach its desktops; a session-0 service
// cannot capture or inject on another session's desktop.)
static HANDLE systemTokenForSession(DWORD session) {
  HANDLE self = nullptr, dup = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ASSIGN_PRIMARY | TOKEN_ADJUST_DEFAULT | TOKEN_ADJUST_SESSIONID, &self)) return nullptr;
  if (DuplicateTokenEx(self, MAXIMUM_ALLOWED, nullptr, SecurityImpersonation, TokenPrimary, &dup)) {
    if (!SetTokenInformation(dup, TokenSessionId, &session, sizeof session)) { CloseHandle(dup); dup = nullptr; }
  }
  CloseHandle(self);
  return dup;
}

// Launch winassist.exe helper <session> as LocalSystem in the session, on the current input desktop.
static HANDLE spawnHelper(DWORD session) {
  HANDLE token = systemTokenForSession(session);
  if (!token) { logline("service: no session token"); return nullptr; }
  wchar_t exe[MAX_PATH]; GetModuleFileNameW(nullptr, exe, MAX_PATH);
  wchar_t cmd[MAX_PATH + 64];
  _snwprintf_s(cmd, _countof(cmd), _TRUNCATE, L"\"%ls\" helper %lu", exe, session);
  STARTUPINFOW si; ZeroMemory(&si, sizeof si); si.cb = sizeof si;
  wchar_t desktop[] = L"winsta0\\default"; si.lpDesktop = desktop; // overridden by the helper's own OpenInputDesktop
  LPVOID env = nullptr; CreateEnvironmentBlock(&env, token, FALSE);
  PROCESS_INFORMATION pi; ZeroMemory(&pi, sizeof pi);
  BOOL ok = CreateProcessAsUserW(token, nullptr, cmd, nullptr, nullptr, FALSE,
                                 CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW, env, nullptr, &si, &pi);
  if (env) DestroyEnvironmentBlock(env);
  CloseHandle(token);
  if (!ok) { char m[80]; _snprintf_s(m, sizeof m, _TRUNCATE, "service: CreateProcessAsUser failed %lu", GetLastError()); logline(m); return nullptr; }
  CloseHandle(pi.hThread);
  return pi.hProcess;
}

// One connected host: keep exactly one helper alive in the active console session. A session-0 service
// cannot see or open the console session's desktops itself, so it does not try to detect the lock
// screen; it only ensures a helper runs IN the session. The helper, being in the session, follows the
// input desktop (Default <-> Winlogon) on its own and tells the host which one has the screen, sending
// the secure desktop's frames and accepting input only while the session is locked (see runHelper).
static void serveHost(HANDLE control) {
  HANDLE helper = nullptr; DWORD onSession = 0xFFFFFFFF;
  while (!g_stop) {
    // Stop keeping a helper alive the moment the host lets go of the control pipe.
    char peek; DWORD avail = 0, got = 0;
    if (!PeekNamedPipe(control, &peek, 0, &got, &avail, nullptr)) break;
    DWORD session = WTSGetActiveConsoleSessionId();
    bool helperDead = helper && WaitForSingleObject(helper, 0) == WAIT_OBJECT_0;
    if (helperDead) { CloseHandle(helper); helper = nullptr; }
    if (session != 0xFFFFFFFF) {
      // (Re)spawn when none runs or the console session changed (fast user switch, sign-out/in).
      if (!helper || session != onSession) {
        if (helper) { TerminateProcess(helper, 0); CloseHandle(helper); helper = nullptr; }
        helper = spawnHelper(session);
        onSession = session;
        if (helper) logline("service: helper in the console session");
        else Sleep(1000); // a session with no console yet (the logon screen before anyone signs in): try again
      }
    }
    Sleep(500);
  }
  if (helper) { TerminateProcess(helper, 0); CloseHandle(helper); }
}

// Waits for an overlapped call on the control pipe that was just begun ('ok' = what it returned): done, or
// the service is stopping, or 'ms' passed (INFINITE: no limit). -> whether it was done; 'n' = its bytes
static bool controlWait(HANDLE pipe, OVERLAPPED& ov, BOOL ok, DWORD ms, DWORD& n) {
  n = 0;
  if (!ok) {
    DWORD e = GetLastError();
    if (e == ERROR_PIPE_CONNECTED) return true; // ConnectNamedPipe: a host was there already
    if (e != ERROR_IO_PENDING) return false;
    HANDLE both[2] = { ov.hEvent, g_stopEvent };
    if (WaitForMultipleObjects(2, both, FALSE, ms) != WAIT_OBJECT_0) {
      CancelIoEx(pipe, &ov);
      GetOverlappedResult(pipe, &ov, &n, TRUE); // 'ov' must outlive the call
      return false;
    }
  }
  return GetOverlappedResult(pipe, &ov, &n, TRUE) != 0;
}

// The control pipe: a host connects, asks with one byte, and the service serves it until it disconnects. One
// host at a time (a PC has one person at its secure desktop). Every wait ends when the service stops, and a
// program that connects and says nothing is let go after HELLO_MS.
#define HELLO_MS 3000
static void controlLoop() {
  HANDLE ev = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  while (!g_stop && ev) {
    // Only an administrator or the interactive user may connect (they are the one at this PC).
    SECURITY_ATTRIBUTES sa; ZeroMemory(&sa, sizeof sa); sa.nLength = sizeof sa;
    ConvertStringSecurityDescriptorToSecurityDescriptorW(CONTROL_SDDL, SDDL_REVISION_1, &sa.lpSecurityDescriptor, nullptr);
    HANDLE pipe = CreateNamedPipeW(CONTROL_PIPE, PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED,
                                   PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 1, 4096, 4096, 0, &sa);
    if (sa.lpSecurityDescriptor) LocalFree(sa.lpSecurityDescriptor);
    if (pipe == INVALID_HANDLE_VALUE) { WaitForSingleObject(g_stopEvent, 500); continue; }
    OVERLAPPED ov; DWORD n = 0;
    ZeroMemory(&ov, sizeof ov); ov.hEvent = ev; ResetEvent(ev);
    if (controlWait(pipe, ov, ConnectNamedPipe(pipe, &ov), INFINITE, n) && !g_stop) {
      // The host asks to start the secure-desktop helper with one byte, 'S'.
      char req = 0;
      ZeroMemory(&ov, sizeof ov); ov.hEvent = ev; ResetEvent(ev);
      if (controlWait(pipe, ov, ReadFile(pipe, &req, 1, nullptr, &ov), HELLO_MS, n) && n == 1 && req == 'S') {
        // One write: a host reads the five bytes at once (older ones look at three or four of them).
        const char ok[5] = { 'o', 'k', ASSIST_PROTOCOL, ASSIST_CAPS, ASSIST_CAPS2 };
        ZeroMemory(&ov, sizeof ov); ov.hEvent = ev; ResetEvent(ev);
        if (controlWait(pipe, ov, WriteFile(pipe, ok, 5, nullptr, &ov), HELLO_MS, n)) {
          logline("service: a host asked for the secure-desktop helper");
          serveHost(pipe); // keeps a helper alive until the host disconnects or the service stops
        }
      } else if (!g_stop) logline("service: a program connected without asking for anything");
    } else if (!g_stop) WaitForSingleObject(g_stopEvent, 200); // connecting failed: never a tight loop
    DisconnectNamedPipe(pipe);
    CloseHandle(pipe);
  }
  if (ev) CloseHandle(ev);
}

static DWORD WINAPI onControl(DWORD code, DWORD, LPVOID, LPVOID) {
  if (code == SERVICE_CONTROL_STOP || code == SERVICE_CONTROL_SHUTDOWN) {
    InterlockedExchange(&g_stop, 1);
    setState(SERVICE_STOP_PENDING);
    if (g_stopEvent) SetEvent(g_stopEvent); // controlLoop's waits
  }
  return NO_ERROR;
}
static VOID WINAPI serviceMain(DWORD, LPWSTR*) {
  g_stopEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  g_statusHandle = RegisterServiceCtrlHandlerExW(SVC_NAME, onControl, nullptr);
  if (!g_statusHandle) return;
  setState(SERVICE_START_PENDING);
  if (!g_stopEvent) { setState(SERVICE_STOPPED); return; }
  setState(SERVICE_RUNNING);
  logline("service: running");
  controlLoop();
  setState(SERVICE_STOPPED);
}

// ---- install / uninstall / status -------------------------------------------------------
// %ProgramFiles%\<folder> and the program's path in it.
static bool installPaths(wchar_t* dir, wchar_t* exe, const wchar_t* folder = SVC_FOLDER) {
  wchar_t pf[MAX_PATH];
  DWORD n = GetEnvironmentVariableW(L"ProgramFiles", pf, MAX_PATH);
  if (!n || n >= MAX_PATH) return false;
  _snwprintf_s(dir, MAX_PATH, _TRUNCATE, L"%ls\\%ls", pf, folder);
  _snwprintf_s(exe, MAX_PATH, _TRUNCATE, L"%ls\\winassist.exe", dir);
  return true;
}
// Stops and deletes the service 'name' (when there is one) and its program, log and folder (a file still in use
// goes at the next restart). -> whether there was one
static bool removeService(SC_HANDLE scm, const wchar_t* name, const wchar_t* folder) {
  SC_HANDLE svc = OpenServiceW(scm, name, SERVICE_ALL_ACCESS);
  if (!svc) return false;
  SERVICE_STATUS st; ControlService(svc, SERVICE_CONTROL_STOP, &st);
  for (int i = 0; i < 50 && QueryServiceStatus(svc, &st) && st.dwCurrentState != SERVICE_STOPPED; i++) Sleep(100);
  if (!DeleteService(svc)) printf("%ls: delete failed (%lu)\n", name, GetLastError()); else printf("%ls: removed\n", name);
  CloseServiceHandle(svc);
  wchar_t dir[MAX_PATH], exe[MAX_PATH], log[MAX_PATH];
  if (installPaths(dir, exe, folder)) {
    const wchar_t* logs[] = { L"assist.log", L"assist.old.log", ADMIN_LIST, ADMIN_KEY };
    for (int i = 0; i < 4; i++) { _snwprintf_s(log, MAX_PATH, _TRUNCATE, L"%ls\\%ls", dir, logs[i]); DeleteFileW(log); }
    bool gone = false;
    for (int i = 0; i < 30 && !gone; i++) { // its helper may take a moment to end
      gone = DeleteFileW(exe) != 0 || GetLastError() == ERROR_FILE_NOT_FOUND;
      if (!gone) Sleep(100);
    }
    if (!gone) MoveFileExW(exe, nullptr, MOVEFILE_DELAY_UNTIL_REBOOT);
    RemoveDirectoryW(dir);
  }
  return true;
}
// Windows starts the service again when it ends without being stopped (a crash): after 5 s, 30 s, then every
// 5 minutes, counted anew after a day. Before 2026-12-22 it stayed down until the PC's next start.
static void restartOnCrash(SC_HANDLE svc) {
  SC_ACTION a[3] = { { SC_ACTION_RESTART, 5000 }, { SC_ACTION_RESTART, 30000 }, { SC_ACTION_RESTART, 300000 } };
  SERVICE_FAILURE_ACTIONSW fa; ZeroMemory(&fa, sizeof fa);
  fa.dwResetPeriod = 24 * 60 * 60; fa.cActions = 3; fa.lpsaActions = a;
  if (!ChangeServiceConfig2W(svc, SERVICE_CONFIG_FAILURE_ACTIONS, &fa)) printf("no restart after a crash (%lu)\n", GetLastError());
}
// Pangmote's own service is not to be changed from the client: not while its channel for administrator windows is up.
#define EXIT_LIVE 6
static bool refusedWhileLive() {
  if (!channelLive()) return false;
  printf("not during a remote session\n");
  return true;
}
// Which client apps may use administrator windows (writeTrusted), without touching the service.
static int trustApps(const wchar_t* payload) {
  if (refusedWhileLive()) return EXIT_LIVE;
  wchar_t dir[MAX_PATH], exe[MAX_PATH];
  if (!installPaths(dir, exe) || GetFileAttributesW(exe) == INVALID_FILE_ATTRIBUTES) { printf("not installed\n"); return 1; }
  if (!writeTrusted(dir, payload)) { printf("the list could not be written (%lu); run as administrator\n", GetLastError()); return 1; }
  printf("written\n");
  return 0;
}
// `apps`: the client apps to allow at once (writeTrusted), or null: the list stays as it is.
static int installService(const wchar_t* apps) {
  if (refusedWhileLive()) return EXIT_LIVE;
  SC_HANDLE scm = OpenSCManagerW(nullptr, nullptr, SC_MANAGER_ALL_ACCESS);
  if (!scm) { printf("open SCM failed (%lu); run as administrator\n", GetLastError()); return 1; }
  // The service runs from a folder only administrators can write to (see the top of this file).
  wchar_t dir[MAX_PATH], exe[MAX_PATH], self[MAX_PATH];
  if (!installPaths(dir, exe) || !GetModuleFileNameW(nullptr, self, MAX_PATH)) { printf("no Program Files folder\n"); CloseServiceHandle(scm); return 1; }
  CreateDirectoryW(dir, nullptr);
  // Installed already (a newer app brings a newer program): stop it, so that its program and its helper
  // let go of the file, replace the program, start it again.
  SC_HANDLE svc = OpenServiceW(scm, SVC_NAME, SERVICE_ALL_ACCESS);
  bool update = svc != nullptr;
  if (svc) {
    SERVICE_STATUS st; ControlService(svc, SERVICE_CONTROL_STOP, &st);
    for (int i = 0; i < 100 && QueryServiceStatus(svc, &st) && st.dwCurrentState != SERVICE_STOPPED; i++) Sleep(100);
  }
  bool copied = _wcsicmp(self, exe) == 0;
  for (int i = 0; i < 30 && !copied; i++) { copied = CopyFileW(self, exe, FALSE) != 0; if (!copied) Sleep(100); } // a helper may take a moment to end
  if (!copied) { printf("copy to %ls failed (%lu)\n", exe, GetLastError()); if (svc) { StartServiceW(svc, 0, nullptr); CloseServiceHandle(svc); } CloseServiceHandle(scm); return 1; }
  if (!svc) {
    wchar_t bin[MAX_PATH + 2]; _snwprintf_s(bin, _countof(bin), _TRUNCATE, L"\"%ls\"", exe);
    svc = CreateServiceW(scm, SVC_NAME, SVC_DISPLAY, SERVICE_ALL_ACCESS, SERVICE_WIN32_OWN_PROCESS,
                         SERVICE_AUTO_START, SERVICE_ERROR_NORMAL, bin, nullptr, nullptr, nullptr, nullptr, nullptr);
    if (!svc) { printf("create service failed (%lu)\n", GetLastError()); CloseServiceHandle(scm); return 1; }
    SERVICE_DESCRIPTIONW d; d.lpDescription = (LPWSTR)L"Lets Pangmote show and use this PC's lock screen for the authorized remote user. Idle until a session asks for it.";
    ChangeServiceConfig2W(svc, SERVICE_CONFIG_DESCRIPTION, &d);
  }
  if (apps && !writeTrusted(dir, apps)) printf("the list of client apps could not be written (%lu)\n", GetLastError());
  restartOnCrash(svc); // on an update too: a service installed before had none
  // The service of the program's old name goes once this one is in place (a failure above leaves the PC with
  // that one) and before this one starts: it holds the pipes this one makes.
  bool wasOld = removeService(scm, OLD_SVC_NAME, OLD_SVC_FOLDER);
  if (!StartServiceW(svc, 0, nullptr) && GetLastError() != ERROR_SERVICE_ALREADY_RUNNING) {
    printf("start failed (%lu)\n", GetLastError()); CloseServiceHandle(svc); CloseServiceHandle(scm); return 1;
  }
  printf(update || wasOld ? "updated and started\n" : "installed and started\n");
  CloseServiceHandle(svc); CloseServiceHandle(scm);
  return 0;
}
static int uninstallService() {
  if (refusedWhileLive()) return EXIT_LIVE;
  SC_HANDLE scm = OpenSCManagerW(nullptr, nullptr, SC_MANAGER_ALL_ACCESS);
  if (!scm) { printf("open SCM failed (%lu); run as administrator\n", GetLastError()); return 1; }
  bool any = removeService(scm, SVC_NAME, SVC_FOLDER);
  if (removeService(scm, OLD_SVC_NAME, OLD_SVC_FOLDER)) any = true;
  if (!any) printf("not installed\n");
  CloseServiceHandle(scm);
  return 0;
}
// "running" / "installed" / "not-installed"; a service of the program's old name says so on a line of its own.
static int statusService() {
  SC_HANDLE scm = OpenSCManagerW(nullptr, nullptr, SC_MANAGER_CONNECT);
  if (!scm) { printf("not-installed\n"); return 1; }
  int rc = 1;
  const wchar_t* names[] = { SVC_NAME, OLD_SVC_NAME };
  for (int i = 0; i < 2; i++) {
    SC_HANDLE svc = OpenServiceW(scm, names[i], SERVICE_QUERY_STATUS);
    if (!svc) continue;
    SERVICE_STATUS st;
    if (QueryServiceStatus(svc, &st)) { printf(st.dwCurrentState == SERVICE_RUNNING ? "running\n" : "installed\n"); rc = 0; }
    CloseServiceHandle(svc);
    if (i) printf("(as %ls, the program's old name: install updates it)\n", names[i]);
    break;
  }
  if (rc) printf("not-installed\n");
  CloseServiceHandle(scm);
  return rc;
}

// ---- grab: capture the current input desktop to a BMP (debugging; no service) ------------
static bool writeBmp(const wchar_t* file, const Frame& f) {
  BITMAPFILEHEADER fh; ZeroMemory(&fh, sizeof fh); fh.bfType = 0x4D42;
  BITMAPINFOHEADER ih; ZeroMemory(&ih, sizeof ih);
  ih.biSize = sizeof ih; ih.biWidth = f.w; ih.biHeight = -f.h; ih.biPlanes = 1; ih.biBitCount = 32; ih.biCompression = BI_RGB;
  int bytes = f.w * f.h * 4;
  fh.bfOffBits = sizeof fh + sizeof ih; fh.bfSize = fh.bfOffBits + bytes;
  HANDLE out = CreateFileW(file, GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (out == INVALID_HANDLE_VALUE) { printf("cannot write %ls (%lu)\n", file, GetLastError()); return false; }
  DWORD w; WriteFile(out, &fh, sizeof fh, &w, nullptr); WriteFile(out, &ih, sizeof ih, &w, nullptr); WriteFile(out, f.bgra, bytes, &w, nullptr);
  CloseHandle(out);
  return true;
}
static int grab(const wchar_t* file) {
  dpiAware();
  HDESK input = nullptr;
  followInputDesktop(input);
  Frame f;
  if (!capture(f, nullptr, 0)) { printf("capture failed (%lu); for a secure desktop run elevated\n", GetLastError()); return 1; }
  int rc = writeBmp(file, f) ? 0 : 1;
  if (!rc) printf("wrote %dx%d\n", f.w, f.h);
  free(f.bgra);
  if (input) CloseDesktop(input);
  return rc;
}
// Every monitor as the helper sends them after 'V': <prefix>-<n>.bmp, and each one's rectangle printed.
static int grabMonitors(const wchar_t* prefix) {
  dpiAware();
  HDESK input = nullptr;
  followInputDesktop(input);
  RECT r[MAX_MONS]; int n = monitorRects(r, MAX_MONS), rc = n ? 0 : 1;
  for (int k = 0; k < n; k++) {
    Frame f;
    if (!captureRect(r[k], f, nullptr, 0)) { printf("monitor %d: capture failed (%lu)\n", k, GetLastError()); rc = 1; continue; }
    wchar_t file[MAX_PATH]; _snwprintf_s(file, MAX_PATH, _TRUNCATE, L"%ls-%d.bmp", prefix, k);
    if (writeBmp(file, f)) printf("monitor %d: %ld,%ld %dx%d\n", k, r[k].left, r[k].top, f.w, f.h); else rc = 1;
    free(f.bgra);
  }
  if (input) CloseDesktop(input);
  return rc;
}

int wmain(int argc, wchar_t** argv) {
  if (argc >= 2) {
    if (_wcsicmp(argv[1], L"install") == 0) return installService(argc >= 3 ? argv[2] : nullptr);
    if (_wcsicmp(argv[1], L"trust") == 0 && argc >= 3) return trustApps(argv[2]);
    if (_wcsicmp(argv[1], L"uninstall") == 0) return uninstallService();
    if (_wcsicmp(argv[1], L"status") == 0) return statusService();
    if (_wcsicmp(argv[1], L"grab") == 0 && argc >= 3) return grab(argv[2]);
    if (_wcsicmp(argv[1], L"grabmon") == 0 && argc >= 3) return grabMonitors(argv[2]);
    if (_wcsicmp(argv[1], L"helper") == 0 && argc == 3) return runHelper((DWORD)_wtoi(argv[2]));
    // A test's helper (release/test-admin.js): a pipe of its own, nothing injected. Never with the service's rights.
    if (_wcsicmp(argv[1], L"dry") == 0 && argc >= 3 && !isSystem()) {
      DWORD own = 0; ProcessIdToSessionId(GetCurrentProcessId(), &own);
      InitializeCriticalSection(&H.ctxLock);
      CloseHandle(CreateThread(nullptr, 0, dryRead, nullptr, 0, nullptr));
      return runHelper(own, argv[2], true);
    }
    printf("usage: winassist.exe install | uninstall | status | trust <client apps> | grab <file.bmp> | grabmon <prefix>\n");
    return 2;
  }
  // No arguments: the Service Manager is starting us.
  SERVICE_TABLE_ENTRYW table[] = { { (LPWSTR)SVC_NAME, serviceMain }, { nullptr, nullptr } };
  if (!StartServiceCtrlDispatcherW(table)) {
    printf("this is a Windows service; use: winassist.exe install\n");
    return 1;
  }
  return 0;
}
