// Start-Pangmote: what a person double-clicks in the unpacked Linux package. It runs pangmote.sh from its own
// folder and is gone. File managers start programs with a double click, but open a script in a text editor; and
// the program itself (Electron, "pangmote") ends without a word on Ubuntu 23.10 and later until its sandbox
// helper is installed, before any code of ours runs. pangmote.sh checks that and says or does what is needed.
// No library, so that it starts on every x86-64 Linux: only readlink, execve, write and exit.
// Built by native/build.js (app/Start-Pangmote and its record), rebuilt and compared by release/ci-native.js.
typedef unsigned long size_t;

static long call(long n, long a, long b, long c) {
  long r;
  __asm__ volatile("syscall" : "=a"(r) : "a"(n), "D"(a), "S"(b), "d"(c) : "rcx", "r11", "memory");
  return r;
}
enum { SYS_write = 1, SYS_execve = 59, SYS_exit = 60, SYS_readlink = 89 };

__attribute__((noreturn)) static void quit(const char *why, size_t n) {
  call(SYS_write, 2, (long)why, (long)n);
  for (;;) call(SYS_exit, 127, 0, 0);
}
#define QUIT(s) quit(s, sizeof(s) - 1)

// sp: argc, argv[0..argc-1], 0, envp..., 0 (what the kernel leaves on the stack)
__attribute__((noreturn, used)) void start(long *sp) {
  static char path[4096 + 16];
  static const char name[] = "pangmote.sh";
  char **argv = (char **)(sp + 1), **envp = argv + *sp + 1;
  long n = call(SYS_readlink, (long)"/proc/self/exe", (long)path, 4096);
  if (n <= 0 || n >= 4096) QUIT("Start-Pangmote: cannot tell where it is\n");
  while (n > 0 && path[n - 1] != '/') n--;
  for (size_t i = 0; i < sizeof name; i++) path[n + (long)i] = name[i];
  if (*sp > 0) argv[0] = path; // its arguments go on to the script
  call(SYS_execve, (long)path, (long)argv, (long)envp);
  QUIT("Start-Pangmote: cannot run pangmote.sh next to it\n");
}
__asm__(".globl _start\n_start:\n  xor %ebp, %ebp\n  mov %rsp, %rdi\n  and $-16, %rsp\n  call start\n");
