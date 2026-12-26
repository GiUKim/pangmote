# 보안 정책 / Security policy

Pangmote(0.9.x까지의 이름은 My Remote)는 PC의 화면과 입력을 통째로 넘기는 프로그램입니다. 접속 키 없이 PC에 들어오거나, 키를 빼내거나,
잠금 화면의 비밀번호를 우회하거나, 업데이트에 다른 코드를 끼워 넣을 수 있는 문제를 찾았다면 **공개 이슈로 올리지 말고**
GitHub의 비공개 신고(저장소의 **Security → Report a vulnerability**)로 알려 주세요. 확인되는 대로 답하고, 고친 버전을
내보낸 뒤에 공개합니다. GitHub 계정이 없다면 홈페이지의 문의 칸([pangmote.com](https://pangmote.com/#faq))에 적어 주세요. 문의는 공개되지 않습니다.

Pangmote (called My Remote up to 0.9.x) hands over a PC's screen and input. If you find a way in without the access key, to read the key,
to get past the lock screen's password, or to slip other code into an update, please **do not open a public
issue**: report it privately through GitHub (**Security → Report a vulnerability** on this repository). It
will be answered as soon as it is checked and made public once a fixed version is out. Without a GitHub account, use
the form on [pangmote.com](https://pangmote.com/#faq); what you send there is not public either.

What the design relies on (details in the README's "보안" section):

- Every signaling message is encrypted and authenticated with keys derived from the 32-byte access key; the
  media channel is trusted through the DTLS fingerprints inside those messages.
- Updates install only when their manifest verifies with the Ed25519 keys built into the app, and the files
  match the manifest.
- The Windows lock screen support (`PangmoteAssist`, `MyRemoteAssist` before 0.10.0; LocalSystem) injects what the host
  sends only while the session is locked, and serves only the signed-in user of that session. Into administrator windows and UAC
  prompts it injects only input sealed for it by a registered device that was allowed with administrator rights at that PC (from
  0.23.0); the host passes it on and can neither read nor make it. Such a device is as good as an administrator of the PC. The
  picture is not authenticated: malware already running as the host's user could show a false one.

Supported: the latest release. 지원 대상은 최신 릴리스입니다.
