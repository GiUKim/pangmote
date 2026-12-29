# Privacy policy

Pangmote (called My Remote up to version 0.9.x) collects no usage data, analytics, crash reports or anything else about you. The one server this project runs is
the relay below, which passes encrypted messages and keeps no record of who sent them. Only when two PCs cannot reach each
other directly, the encrypted screen, sound and input pass through it too, which it cannot read (from version 0.22.0). It
also takes the questions you choose to send to the developer (see "Questions to the developer"). The program connects to other systems only for what it does. One exception, in the Android app only: its list of PCs shows a Google AdMob banner ad,
and Google's ad software in the app processes data about the phone for it, under Google's privacy policy (see "Ads in
the Android app" below). The PC program has no ads.

| What | To where | When | What they see |
|---|---|---|---|
| The handshake between your PCs, and the client page the host hands to a client (encrypted with keys derived from the access key) | the relay: `relay.pangmote.com`, an [ntfy](https://ntfy.sh) server this project runs (at DigitalOcean, Singapore; until version 0.16.x the public server ntfy.sh), or the server set in the host's `config.json` | while the host runs (it listens), and when a client connects | the PCs' IP addresses, the times, and messages it cannot read (the client page goes as an encrypted file the relay keeps for up to 3 hours); never the access key, the screen or what you type |
| Finding a direct path between your PCs | the STUN servers `stun.l.google.com` (Google) and `stun.cloudflare.com` (Cloudflare), or those set in `config.json` | when a connection is set up | the PCs' IP addresses |
| The same handshake on a network without the internet, when "Connect on the same network" is on in the host window (off by default) | the host itself: it listens on TCP port 7264 (`lanPort`) for PCs of its own network and passes only the messages of its own access key, devices and one-time codes, still encrypted; such a connection uses no STUN server | while the host runs with it on | the client PCs of the network that connect, and nothing else |
| The screen, sound, input, clipboard, files, and the client's connection measurements | directly between your PCs (WebRTC, encrypted end to end) | during a connection | nobody but your PCs (a TURN server you add yourself would relay the encrypted stream) |
| The same, only when your PCs cannot reach each other directly (from version 0.22.0; `turn: 'off'` in the host's `config.json` turns it off) | through a server this project runs, on the same machine as the relay (`relay.pangmote.com`, a TURN server; at DigitalOcean, Singapore), still encrypted from PC to PC | from the second try of a connection whose first, direct one failed; at once when it was needed the last time | the PCs' IP addresses, the times and how much was sent; never the screen, sound, input, clipboard or files, which it cannot decrypt |
| Updates of the installed app | this repository's releases on GitHub (`github.com`) | 20 seconds after the app starts and every 6 hours; from 0.25.0 also when a client connects to the host, if the last time was over an hour ago | GitHub sees the PC's IP address and that it asked for the latest version |
| A question or problem report you send to the developer yourself (the program: "Send to the developer" under a problem report; the home page: the form under its questions) | `relay.pangmote.com`, which passes it on to a private repository on GitHub that only the developer can open | only when you press the button; nothing is sent before | what you wrote, your e-mail address if you gave one and, from the program, the problem report as it was shown to you with the version, the system and the language |
| A banner ad under the Android app's list of PCs (not in the PC program, never while a PC is open) | Google AdMob, through the Google Mobile Ads SDK in the app; in the EEA, the UK and Switzerland first Google's consent form (User Messaging Platform) | while the app's list of PCs is on screen | Google: the phone's IP address (an approximate location), the advertising ID, the app set ID and other device identifiers, device and app information, how the ad was shown and tapped, and diagnostics of the ad software; never a PC's screen, sound, input, clipboard or files, nor the list of PCs or any key or token |

- **Updates:** an ordinary update is only announced and is installed when you say so; one marked critical
  installs itself; a new base of the app (a new Electron) is downloaded and put in place by itself while no
  session is on. Whatever is downloaded is checked against the project's signature before it runs.
- **The relay `relay.pangmote.com`** keeps the encrypted messages and files for up to 3 hours, and an internet address
  only in memory, to limit how much one address may send (20 000 messages a day). It keeps no access log; its error
  log, which may name an address, is kept 7 days. It takes nothing from a web page of another site (only from
  Pangmote's own pages). How it is set up: [relay/](relay/).
- **When your PCs cannot reach each other directly** (some company and mobile networks), both connect to this project's TURN
  server and it passes on what they encrypted for each other. The host asks the relay for a name and password for it that
  last half an hour and say nothing about you. The server keeps no log of who used it; how many times an address asked is
  kept in memory only, for up to a day, and the total traffic of the server is counted to stay within its plan. The
  client says so when a connection goes that way.
- **Questions to the developer:** a problem report is made on your PC, leaves out the access key, device tokens, one-time
  codes, the PC's and your account's name and most of every internet address, and is shown to you in full first; it is
  sent only when you press the button, and only what was shown. All of it is used to find the problem and to answer you,
  for nothing else, and is not made public; a confirmed bug may become a public issue in the developer's own words. The
  server passes it on to GitHub (United States), normally within seconds, and then deletes it; one GitHub refuses is kept
  there for up to 30 days. The internet address it came from is kept in memory only, for up to a day, against floods, and
  is not passed on. The e-mail address and the problem report are deleted 90 days after the question is dealt with, a year
  after it came at the latest; what you wrote stays in the private repository until you ask for it to be deleted (give the
  number you were shown). The developer works on questions with an AI assistant (Claude, by Anthropic), which reads them
  for that. Do not write your access key or any password. The Android app has no such button.
- **When the relay refuses the host's messages** (HTTP 429, which the relay answers once an internet address has
  sent its messages of the day): the host asks the same relay how many messages remain and when the limit resets
  (`/v1/account`, without an account), to say so in the host window. It asks when the refusals begin and at most
  every 10 minutes while they last; the question carries nothing, and the relay sees the PC's IP address as it
  does anyway.
- **Stays on your PC:** the access key (encrypted by the system), the list of PCs, the access log of the host,
  the diagnostics log (`diag.log`: figures about the connection) and the settings. None of it is sent anywhere by itself; the end of some logs is part of a problem report,
  which you read before you send it.
- **Privacy mode (Windows hosts):** while it covers the host's monitors, the program watches the host PC's mouse,
  keyboard, touchpad, touch screen and pen only for whether one is used, to uncover them at once. Which key or what was
  typed is not read; the host's own log notes the kind of device that lifted it. Nothing of it is sent anywhere.
- **Unlocking a Linux host with GNOME on Wayland** (from version 0.22.0): while its screen is locked, the client asks for the
  password you sign in to that PC with. It goes only over the encrypted connection between the two devices, that PC's own
  system checks it, and it is kept nowhere and written to no log. The host's access log notes that somebody tried and
  whether it worked.
- **Administrator windows of a Windows host** (from version 0.23.0, only when you allow a device at that PC): what you do in them
  goes over the same encrypted connection, sealed once more for that PC's system service. The device and the PC each keep a
  key for this, and the PC a list of the devices you allowed (their public keys and names). None of it is sent anywhere else.
- **Adding a phone with a QR code:** the code the host window shows is a link to `giukim.github.io` (GitHub Pages) with a
  one-time code after `#`. The Pangmote app reads it without opening the link; opened in a browser, the phone asks
  GitHub for that page (GitHub sees its IP address), and the part after `#` is never sent there.
- **The Android app** (Pangmote for Android, `kr.pangmote.app`: a phone that controls your PCs) connects to the same relay,
  STUN servers and PCs as above (and, where no direct connection is possible, the same TURN server), and, for its banner ad, to Google (next item). The **camera** is used only while its QR scanner is open, to read the
  code of a host window; pictures are neither kept nor sent. **On the phone** stay the list of PCs (the names you gave
  them, what system they run, when you last connected) and each PC's device token and (from 0.4.0) the phone's key for administrator windows, both encrypted with a key of the
  phone's Android Keystore; none of it is backed up or moved to another phone, and an access key you type is not stored. The
  system **WebView** the app runs its pages in is told to send no usage figures to Google, and the app's own pages are
  not looked up in Safe Browsing (they come from the app itself; links go to your browser); the ad's WebView keeps Safe
  Browsing on. The **vibration** is a short one when a long
  press is recognized. When the app is installed, Android itself fetches
  `giukim.github.io/.well-known/assetlinks.json` to check that the QR links belong to the app (GitHub sees the phone's IP
  address). Google Play, which installs and updates the app, has its own privacy policy.
- **Ads in the Android app** (from version 0.3.0 of the app): one Google AdMob banner at the bottom of the list of PCs.
  The picture of a PC never has one: the banner is removed while a PC is open, so no ad is requested then. The
  Google Mobile Ads SDK in the app collects and shares with Google, for advertising, analytics and fraud prevention,
  the phone's IP address (which may give its approximate location), the advertising ID, the app set ID, interactions
  with the ad (app launches, taps), and diagnostics of the app and the SDK (crash logs, launch time); Google's own list:
  https://developers.google.com/admob/android/privacy/play-data-disclosure. It gets nothing of what Pangmote does: not a PC's screen, sound, input, clipboard or files, nor
  the list of PCs, the device tokens or the access keys. Where the law asks for consent (the EEA, the UK, Switzerland)
  Google's consent form comes first, and "Privacy choices for ads" under the list changes the answer later. You can
  reset or delete the advertising ID in Android's settings. Tapping the ad opens Google's or the advertiser's page in
  your browser. How Google uses data from apps that show its ads: https://policies.google.com/technologies/partner-sites. This project gets only Google's reports
  in aggregate (such as how many ads were shown and tapped, by country), never anything about one person.
- **Links** in the program (sponsoring, reporting a problem, the business inquiry) open your browser only when
  you click them.
- **No spell checker:** the program turns off the engine's spell checker, which would otherwise fetch a
  dictionary from Google's servers.
- A client opened as `pangmote-client.html` in a browser is also subject to that browser's own behaviour.

This policy covers the program as published here and the home page's form. Questions: the form on [pangmote.com](https://pangmote.com/#faq),
or [open an issue](https://github.com/GiUKim/pangmote/issues).

---

## 개인정보 처리 방침

Pangmote(0.9.x까지의 이름은 My Remote)는 사용 기록, 분석 정보, 오류 보고 등 사용자에 대한 어떤 정보도 모으지 않습니다. 이 프로젝트가 운영하는 서버는
아래의 중계 서버 하나뿐이며, 암호화된 메시지를 전달할 뿐 누가 보냈는지 기록하지 않습니다. 두 PC가 직접 연결되지 못할 때만
암호화된 화면, 소리, 입력도 이 서버를 거치며, 서버는 그 내용을 볼 수 없습니다(0.22.0부터). 사용자가 직접 보내는 문의도 이 서버가
받습니다(아래 "개발자에게 보내는 문의"). 프로그램은 하는 일에 필요한 곳에만
접속합니다. 예외는 안드로이드 앱 하나입니다: 앱의 PC 목록 화면에 Google AdMob 배너 광고가 나오고, 이를 위해 앱 안의 Google 광고
소프트웨어가 Google의 개인정보처리방침에 따라 휴대폰에 대한 데이터를 처리합니다(아래 "안드로이드 앱의 광고"). PC 프로그램에는 광고가
없습니다.

| 무엇 | 어디로 | 언제 | 그쪽에서 보이는 것 |
|---|---|---|---|
| 두 PC 사이의 연결 절차, 호스트가 클라이언트에 주는 화면 페이지 (접속 키에서 만든 키로 암호화) | 중계 서버: 이 프로젝트가 운영하는 [ntfy](https://ntfy.sh) 서버 `relay.pangmote.com`(DigitalOcean 싱가포르. 0.16.x까지는 공개 서버 ntfy.sh) 또는 호스트 `config.json`에 정한 서버 | 호스트가 켜져 있는 동안(기다림), 클라이언트가 접속할 때 | PC의 IP 주소, 시각, 읽을 수 없는 메시지(화면 페이지는 중계 서버가 최대 3시간 보관하는 암호화된 파일로 갑니다). 접속 키, 화면, 입력 내용은 보이지 않습니다 |
| 두 PC가 직접 연결할 길 찾기 | STUN 서버 `stun.l.google.com`(Google), `stun.cloudflare.com`(Cloudflare) 또는 `config.json`에 정한 서버 | 연결을 맺을 때 | PC의 IP 주소 |
| 인터넷 없는 망에서의 같은 연결 절차 (호스트 창에서 "같은 망에서 접속"을 켰을 때. 기본은 꺼짐) | 호스트 자신: 같은 망의 PC를 위해 TCP 포트 7264(`lanPort`)를 열고, 자기 접속 키·기기·1회용 코드의 메시지만 암호화된 그대로 전달합니다. 이렇게 맺은 연결은 STUN 서버를 쓰지 않습니다 | 이 기능을 켠 호스트가 실행 중일 때 | 접속하는 같은 망의 클라이언트 PC만 |
| 화면, 소리, 입력, 클립보드, 파일, 클라이언트의 연결 측정값 | 두 PC 사이에 직접 (WebRTC, 종단간 암호화) | 연결 중 | 두 PC 외에는 아무도 볼 수 없습니다 (직접 추가한 TURN 서버는 암호화된 흐름을 전달만 합니다) |
| 위와 같은 것. 두 PC가 직접 연결되지 못할 때만 (0.22.0부터. 호스트 `config.json`의 `turn: 'off'`로 끕니다) | 이 프로젝트가 운영하는 서버(중계 서버와 같은 기계 `relay.pangmote.com`의 TURN 서버. DigitalOcean 싱가포르)를 거쳐, 두 PC 사이의 암호화는 그대로 | 직접 연결을 시도해 실패한 뒤 두 번째 시도부터. 지난번에 필요했다면 처음부터 | PC의 IP 주소, 시각, 주고받은 양. 화면, 소리, 입력, 클립보드, 파일은 암호를 풀 수 없어 보이지 않습니다 |
| 설치된 앱의 업데이트 확인 | 이 저장소의 GitHub 릴리스 (`github.com`) | 앱 시작 20초 뒤와 6시간마다. 0.25.0부터는 호스트에 클라이언트가 접속했을 때도(마지막 확인이 한 시간 넘게 지났을 때만) | GitHub에 PC의 IP 주소와 최신 버전을 물었다는 사실 |
| 사용자가 직접 개발자에게 보내는 문의나 문제 보고서 (프로그램: 문제 보고서의 "개발자에게 보내기", 홈페이지: 자주 묻는 질문 아래의 문의 칸) | `relay.pangmote.com`. 받은 것을 개발자만 볼 수 있는 GitHub 비공개 저장소로 전달합니다 | 버튼을 누를 때만. 그 전에는 아무것도 보내지 않습니다 | 적은 내용, 적었다면 이메일 주소. 프로그램에서 보내면 화면에 보인 그대로의 문제 보고서와 버전, 운영체제, 언어 |
| 안드로이드 앱 PC 목록 화면 아래의 배너 광고 (PC 프로그램에는 없음. PC를 연 동안에는 나오지 않음) | 앱 안의 Google 모바일 광고 SDK를 통해 Google AdMob. 유럽경제지역(EEA)·영국·스위스에서는 먼저 Google의 동의 양식(User Messaging Platform) | 앱의 PC 목록 화면이 떠 있는 동안 | Google에: 휴대폰의 IP 주소(대략적인 위치), 광고 ID, 앱 세트 ID 등 기기 식별자, 기기와 앱 정보, 광고가 보이고 눌린 기록, 광고 소프트웨어의 진단 정보. PC의 화면, 소리, 입력, 클립보드, 파일, PC 목록, 키나 토큰은 절대 아닙니다 |

- **업데이트:** 일반 업데이트는 알리기만 하고 사용자가 고를 때 설치합니다. 중요 업데이트는 스스로 설치됩니다. 앱
  바탕(새 Electron)은 연결이 없을 때 스스로 내려받아 바꿉니다. 내려받은 것은 실행 전에 프로젝트의 서명을 확인합니다.
- **중계 서버 `relay.pangmote.com`**은 암호화된 메시지와 파일을 최대 3시간 보관하고, 인터넷 주소는 주소 하나가 보낼 수 있는 양을
  제한하려고(하루 메시지 20,000개) 메모리에만 둡니다. 접속 기록은 남기지 않습니다. 주소가 적힐 수 있는 오류 기록은 7일 보관합니다.
  다른 사이트의 웹 페이지에서 오는 요청은 받지 않습니다(Pangmote 자신의 페이지만). 구성: [relay/](relay/).
- **두 PC가 직접 연결되지 못할 때**(일부 회사망과 모바일망): 두 PC가 모두 이 프로젝트의 TURN 서버에 접속하고, 서버는 서로에게
  암호화해 보낸 것을 전달만 합니다. 호스트가 중계 서버에서 30분 동안만 쓰는 이름과 암호를 받아 오며, 거기에 사용자에 대한 정보는
  없습니다. 누가 썼는지 기록을 남기지 않습니다. 주소 하나가 몇 번 요청했는지는 메모리에만 최대 하루 두고, 서버의 전체 전송량은
  요금제 한도를 지키려고 셉니다. 이렇게 연결되면 조종 화면에 알려 줍니다.
- **개발자에게 보내는 문의:** 문제 보고서는 사용자의 PC에서 만들어지며 접속 키, 기기 토큰, 1회용 코드, PC와 계정의 이름, 인터넷 주소의
  대부분을 뺍니다. 먼저 전체를 화면에 보여 주고, 버튼을 눌렀을 때 보인 그대로만 보냅니다. 문제를 찾고 답하는 데만 쓰고 공개하지
  않습니다. 확인된 버그는 개발자가 새로 쓴 글로 공개 이슈가 될 수 있습니다. 서버는 받은 것을 보통 몇 초 안에 GitHub(미국)로 전달하고
  지웁니다. GitHub가 거절한 것은 서버에 최대 30일 둡니다. 보낸 쪽의 인터넷 주소는 도배를 막으려고 메모리에만 최대 하루 두고
  전달하지 않습니다. 이메일 주소와 문제 보고서는 처리가 끝나고 90일 뒤, 늦어도 받은 지 1년 뒤에 지웁니다. 적은 내용은 비공개 저장소에
  남으며, 접수 번호를 알려 주시면 지웁니다. 개발자는 문의를 AI 도우미(Anthropic의 Claude)와 함께 살펴보며, 이때 Claude가 내용을
  읽습니다. 접속 키나 비밀번호는 적지 마세요. 안드로이드 앱에는 이 버튼이 없습니다.
- **중계 서버가 호스트의 메시지를 거부할 때**(HTTP 429. 중계 서버는 인터넷 주소 하나가 하루 한도를 다 쓰면 이렇게 답합니다):
  호스트 창에 알리려고 같은 중계 서버에 남은 메시지 수와 한도가 풀리는 시각을 묻습니다(`/v1/account`, 계정 없이). 거부가
  시작될 때, 그리고 거부가 이어지는 동안 10분에 한 번까지 묻습니다. 질문에 담아 보내는 것은 없고, 중계 서버에는 원래처럼
  PC의 IP 주소만 보입니다.
- **이 PC에만 남는 것:** 접속 키(시스템이 암호화), PC 목록, 호스트의 접속 기록, 진단 기록(`diag.log`: 연결에 대한
  숫자), 설정. 스스로 어디로도 보내지 않습니다. 일부 기록의 끝부분은 문제 보고서에 들어가며, 보내기 전에 직접 읽을 수 있습니다.
- **프라이버시 보호(Windows 호스트):** 호스트의 모니터를 가리는 동안 그 PC의 마우스, 키보드, 터치패드, 터치스크린, 펜이 쓰였는지만
  살펴 바로 풉니다. 어떤 키를 눌렀는지, 무엇을 입력했는지는 읽지 않으며, 호스트 자체 기록에 무슨 장치로 풀렸는지만 적습니다.
  어디로도 보내지 않습니다.
- **GNOME Wayland를 쓰는 Linux 호스트의 잠금 풀기**(0.22.0부터): 호스트의 화면이 잠겨 있으면 클라이언트가 그 PC에 로그인할 때 쓰는
  비밀번호를 묻습니다. 비밀번호는 두 기기 사이의 암호화된 연결로만 가고, 그 PC의 시스템이 확인합니다. 어디에도 저장하지 않고
  기록에도 남기지 않습니다. 호스트의 접속 기록에는 시도가 있었고 맞았는지만 적습니다.
- **Windows 호스트의 관리자 권한 창**(0.23.0부터, 그 PC에서 기기를 허용한 경우만): 그 창에서 하는 입력은 같은 암호화된 연결로 가며,
  그 PC의 시스템 서비스만 열 수 있게 한 번 더 암호화합니다. 기기와 PC가 이를 위한 키를 하나씩 보관하고, PC는 허용한 기기의
  목록(공개 키와 이름)을 보관합니다. 다른 곳으로는 보내지 않습니다.
- **QR 코드로 휴대폰 추가:** 호스트 창의 QR은 `giukim.github.io`(GitHub Pages) 주소에 `#` 뒤로 1회용 코드를 붙인 링크입니다.
  Pangmote 앱은 링크를 열지 않고 읽기만 합니다. 브라우저로 열면 휴대폰이 GitHub에 그 페이지를 요청하고(GitHub에는 IP 주소가
  보임), `#` 뒤의 코드는 보내지 않습니다.
- **안드로이드 앱**(Pangmote for Android, `kr.pangmote.app`: PC를 조종하는 휴대폰)은 위와 같은 중계 서버, STUN 서버, PC와(직접 연결되지 못할 때는 같은 TURN 서버와도),
  배너 광고를 위해 Google(다음 항목)에 접속합니다. **카메라**는 QR 읽기 화면이 열려 있는 동안 호스트 창의 코드를 읽는 데만 쓰고, 영상은 저장하거나 보내지 않습니다.
  **휴대폰 안에만 남는 것:** PC 목록(붙인 이름, PC의 운영체제, 마지막 접속 시각)과 PC마다의 기기 토큰, 관리자 권한 창용 키(0.4.0부터). 토큰과 키는 휴대폰의
  Android Keystore 키로 암호화하고, 모두 백업하거나 다른 휴대폰으로 옮기지 않습니다. 입력한 접속 키는 저장하지 않습니다. 앱이
  페이지를 여는 시스템 **WebView**에는 Google에 사용 통계를 보내지 말라고 설정하고, 앱 자신의 페이지는 세이프 브라우징으로 조회하지
  않습니다(앱 안에 든 페이지이고, 링크는 휴대폰 브라우저로 엽니다). 광고의 WebView에는 세이프 브라우징이 켜져 있습니다. **진동**은 길게
  누르기가 인식될 때 짧게 한 번입니다. 앱을 설치할 때 Android가 QR 링크가 이 앱의 것인지 확인하려고
  `giukim.github.io/.well-known/assetlinks.json`을 받아 갑니다(GitHub에 휴대폰의 IP 주소가 보임). 앱을 설치하고 업데이트하는
  Google Play에는 Google의 개인정보처리방침이 적용됩니다.
- **안드로이드 앱의 광고**(앱 0.3.0부터): PC 목록 화면 맨 아래에 Google AdMob 배너 광고 하나. PC 화면에는 절대 나오지 않습니다:
  PC를 연 동안에는 배너를 없애므로 광고 요청도 하지 않습니다. 앱 안의 Google 모바일 광고 SDK는 광고, 분석, 부정 행위 방지를
  위해 휴대폰의 IP 주소(대략적인 위치를 알 수 있음), 광고 ID, 앱 세트 ID, 광고와의 상호작용(앱 실행, 누르기), 앱과 SDK의 진단
  정보(오류 기록, 실행 시간)를 수집해 Google과 공유합니다. Google의 목록: https://developers.google.com/admob/android/privacy/play-data-disclosure. Pangmote가 하는 일은 SDK에
  전혀 가지 않습니다: PC의 화면, 소리, 입력, 클립보드, 파일, PC 목록, 기기 토큰, 접속 키. 법이 동의를 요구하는 곳(유럽경제지역,
  영국, 스위스)에서는 먼저 Google의 동의 양식이 나오고, 나중에 목록 아래의 "광고 개인정보 설정"으로 답을 바꿀 수 있습니다. 광고
  ID는 Android 설정에서 재설정하거나 삭제할 수 있습니다. 광고를 누르면 Google이나 광고주의 페이지가 휴대폰 브라우저로 열립니다.
  Google이 광고를 싣는 앱의 데이터를 쓰는 방법: https://policies.google.com/technologies/partner-sites. 이 프로젝트는 Google의 집계 보고서(국가별로 광고가 몇 번
  보이고 눌렸는지 등)만 받으며, 한 사람에 대한 것은 받지 않습니다.
- **프로그램 안의 링크**(후원, 문제 신고, 업무용 문의)는 누를 때만 브라우저로 열립니다.
- **맞춤법 검사 없음:** 엔진의 맞춤법 검사를 꺼서, Google 서버에서 사전을 내려받지 않습니다.
- 브라우저로 연 `pangmote-client.html`에는 그 브라우저 자체의 동작도 적용됩니다.

문의: [이슈 열기](https://github.com/GiUKim/pangmote/issues)
