# Google Play 스토어 등록정보 (Pangmote for Android)

기본 언어는 한국어(ko-KR), 번역으로 영어(en-US)를 추가합니다. 그림은 `art/`에 있습니다(`node android/play/art.js`로 다시 그림).
글자 수 한도: 앱 이름 30자, 간단한 설명 80자, 자세한 설명 4000자.

## 한국어 (ko-KR)

**앱 이름**

```
Pangmote - 원격 데스크톱
```

**간단한 설명** (2026-12-18: "무료"를 뺌. Play가 영어판의 "Free"를 홍보 문구로 경고했습니다. 0.3.0을 올릴 때 Play Console에도 반영)

```
휴대폰으로 내 PC를 그 앞에 앉은 것처럼. P2P 직접 연결, 종단간 암호화.
```

**자세한 설명**

```
Pangmote는 다른 곳에 있는 내 PC를 휴대폰으로 조종하는 무료 원격 데스크톱입니다. PC에는 무료 Pangmote 호스트(Windows 10·11, Linux X11 세션과 GNOME Wayland)를 설치해 켜 둡니다.

■ 그 앞에 앉은 것처럼
• 트랙패드 방식: 화면 전체가 노트북 터치패드가 됩니다. 손가락을 끄는 만큼 커서가 움직여서 작은 버튼도 정확하게 누릅니다.
• 탭은 클릭, 길게 누르고 떼면 오른쪽 클릭, 길게 누른 채 끌면 드래그, 두 손가락으로 스크롤과 확대입니다.
• PC의 입력칸을 누르면 휴대폰 키보드가 저절로 올라오고, 입력하는 줄이 키보드 위에 보입니다. 한글도 그대로 입력됩니다.
• 모니터가 여러 대면 두 손가락으로 옆으로 밀어 옆 모니터로 넘어갑니다.
• 손가락이 닿은 곳을 누르는 직접 터치 방식도 있습니다.

■ QR 한 번으로 연결
• PC의 호스트 창에서 "휴대폰 추가" QR을 찍으면 그 PC가 목록에 들어가고, 다음부터는 누르기만 하면 접속합니다.
• QR에는 접속 키가 들어 있지 않고, 한 번 쓰이면 바로 바뀝니다.

■ 안전하게
• 화면과 입력은 휴대폰과 PC 사이를 직접(P2P), 종단간 암호화되어 오갑니다.
• 연결을 맺는 메시지는 Pangmote 중계 서버를 거치지만 암호화되어 있어 중계 서버도 읽을 수 없습니다.
• 회원 가입이 없고, Pangmote는 사용 기록을 모으지 않습니다.
• PC 목록 화면 아래에 Google AdMob 배너 광고가 하나 나옵니다. 원격 조종 화면에는 광고가 없고, PC의 화면이나 입력 내용 같은 원격 조종 세션의 데이터는 수집하지 않습니다. 광고를 싣기 위해 Google 모바일 광고 SDK가 광고 ID와 기기 정보 등을 처리할 수 있습니다.
• 휴대폰을 잃어버리면 PC의 호스트 창에서 그 휴대폰만 차단할 수 있습니다.

■ 알아 두세요
• PC에 Pangmote 호스트가 켜져 있어야 합니다. 내려받기: https://pangmote.com
• PC는 켜져 있고 절전 모드가 꺼져 있어야 합니다.
• 회사 PC는 회사의 보안 정책이 허용할 때만 쓰세요.
• 개인이 만든 오픈소스(MIT) 프로그램이며 보안 감사를 받지 않았습니다.
```

**출시 노트** (0.4.0, versionCode 7: 관리자 권한 창)

```
Windows PC에서 관리자 권한으로 실행된 창(작업 관리자, 설치 프로그램 등)과 권한 확인 창(UAC)을 휴대폰에서 그대로 조종할 수 있습니다. PC의 Pangmote가 0.23.0 이상이어야 하고, PC 앞에서 이 휴대폰을 한 번 허용해야 합니다. 와이파이와 모바일 데이터를 오갈 때 더 빨리 다시 연결됩니다. PC를 0.24.0 이상으로 업데이트하면 손가락이 화면 끝에 닿아도 커서가 계속 움직이고, 빈 여백에 커서 주변이 크게 보입니다.
```

**출시 노트** (0.3.1, versionCode 6: 안정성)

```
Wi-Fi와 모바일 데이터가 바뀌면 더 빨리 다시 연결합니다. 카메라 앱으로 QR 코드를 열면 PC를 추가하기 전에 먼저 묻습니다. PC를 조종하지 않을 때는 휴대폰 화면이 평소처럼 꺼집니다. 메모리가 부족할 때 앱이 꺼지는 대신 PC 목록으로 돌아옵니다.
```

**출시 노트** (0.3.0, versionCode 5: 광고)

```
PC 목록 화면 아래에 배너 광고가 하나 들어갑니다(Pangmote를 무료로 이어 가기 위해서입니다). PC를 조종하는 화면에는 광고가 나오지 않고, PC의 화면이나 입력 내용은 광고 쪽으로 가지 않습니다. 유럽처럼 동의가 필요한 곳에서는 처음에 광고 동의를 묻고, 목록 아래 "광고 개인정보 설정"에서 바꿀 수 있습니다.
```

**출시 노트** (프로덕션 첫 버전: 0.2.2, versionCode 4. 내부 테스트에 올릴 때도 이것을 쓰면 승격할 때 그대로 따라갑니다)

```
첫 정식 버전입니다. 다른 곳에 있는 내 PC를 휴대폰으로 조종합니다. PC 호스트 창의 QR 코드로 PC를 추가하고, 트랙패드 방식으로 조종하며, PC의 입력칸을 누르면 키보드가 올라옵니다. 두 손가락을 옆으로 밀면 옆 모니터로 갑니다. PC의 Pangmote는 0.17.0 이상이어야 합니다(설치한 PC 앱은 스스로 업데이트합니다).
```

**출시 노트** (0.2.2를 비공개 테스트에 올릴 때, 기존 테스터용)

```
다시 접속됩니다. 12월 16일부터 공용 중계 서버가 앱의 연결 신호를 막아 접속할 수 없었습니다. 이제 Pangmote 전용 중계 서버를 씁니다. PC의 Pangmote도 0.17.0 이상이어야 합니다(설치한 PC 앱은 스스로 업데이트합니다).
```

**출시 노트** (비공개 테스트 첫 버전)

```
첫 시험 버전입니다. QR로 PC 추가, 트랙패드 방식, 입력칸을 누르면 올라오는 키보드, 두 손가락으로 옆 모니터. PC의 Pangmote 호스트는 0.12.1 이상이어야 합니다.
```

## English (en-US)

**App name**

```
Pangmote - Remote Desktop
```

**Short description** (2026-12-18: "Free" taken out after Play flagged it as promotional wording)

```
Use your own PC from your phone as if you sat at it. Direct and encrypted.
```

**Full description**

```
Pangmote is a free remote desktop: your phone controls your own PC somewhere else. The PC runs the free Pangmote host (Windows 10 or 11, or Linux with an X11 or GNOME Wayland session).

■ As if you sat at it
• Trackpad mode: the whole screen is a laptop's touchpad. The pointer moves as far as your finger, so even small buttons are easy to hit.
• Tap to click, long press and release for a right-click, long press and move to drag, two fingers to scroll and zoom.
• Tap a text field on the PC and the phone's keyboard comes up by itself, with the line you type kept above it.
• Several monitors: move two fingers sideways to go to the monitor beside.
• Direct touch mode is there too: a touch presses where your finger is.

■ Connected with one QR code
• Scan the "Add a phone" QR code in the PC's host window and the PC stays on your list: from then on, one tap connects.
• The QR code holds no access key and changes as soon as it is used.

■ Safe
• The screen and your input go directly between the phone and the PC (peer to peer), end-to-end encrypted.
• The messages that set up a connection pass Pangmote's relay, encrypted so that the relay cannot read them either.
• No account, and Pangmote collects no usage data.
• A Google AdMob banner ad appears under the list of PCs. No ad is shown while you control a PC, and no data of a remote session (the PC's screen, what you type) is collected. To serve the ads, the Google Mobile Ads SDK may process the advertising ID and device information.
• Lost your phone? Block just that phone in the PC's host window.

■ Good to know
• The PC needs the Pangmote host running. Download: https://pangmote.com
• The PC must be on, with sleep turned off.
• Use it with a work PC only where your company's security policy allows it.
• Open source (MIT), made by one person, not security audited.
```

**Release notes** (0.4.0, versionCode 7: administrator windows)

```
On a Windows PC, windows running as administrator (Task Manager, installers) and permission prompts (UAC) can now be used from the phone. The PC's Pangmote must be 0.23.0 or later, and you allow this phone once at the PC. Reconnects sooner when the phone moves between Wi-Fi and mobile data. With 0.24.0 on the PC the pointer keeps going when your finger reaches the edge of the screen, and the part around it is shown larger in the empty margin.
```

**Release notes** (0.3.1, versionCode 6: stability)

```
Reconnects sooner when the phone moves between Wi-Fi and mobile data. Opening a QR code with the camera app now asks before a PC is added. The phone's screen turns off as usual while no PC is open. When memory runs out, the app comes back with the list of PCs instead of closing.
```

**Release notes** (0.3.0, versionCode 5: ads)

```
A banner ad now appears under the list of PCs (it keeps Pangmote free). No ad is shown while you control a PC, and nothing of the PC's screen or your typing goes to the ads. Where the law asks for consent (such as in Europe), the app asks first, and "Privacy choices for ads" under the list changes the answer.
```

**Release notes** (first production release: 0.2.2, versionCode 4; use it for the internal test too, and promotion carries it over)

```
First release. Control your own PC elsewhere from your phone: add the PC with the QR code in its host window, control it in trackpad mode, and the keyboard comes up when you tap a text field on the PC. Move two fingers sideways for the monitor beside. The PC's Pangmote must be 0.17.0 or later (an installed PC app updates itself).
```

**Release notes** (0.2.2 for the closed test's testers)

```
Connecting works again. From December 16 the public relay refused the app's connection messages. Pangmote now uses a relay of its own. The PC's Pangmote must be 0.17.0 or later (an installed PC app updates itself).
```

**Release notes** (first closed test)

```
First test version: add a PC with a QR code, trackpad mode, the keyboard that comes up on a text field, two fingers to the monitor beside. The PC's Pangmote host must be 0.12.1 or later.
```

## 그림

| 항목 | 파일 | 규격 |
|---|---|---|
| 앱 아이콘 | `art/icon-512.png` | 512x512 PNG (Play가 모서리를 둥글게 깎음) |
| 그래픽 이미지 (feature graphic) | `art/feature-ko.jpg`, `art/feature-en.jpg` | 1024x500, 투명 없음 |
| 휴대전화 스크린샷 | `art/list-ko.jpg`, `art/list-en.jpg` + 휴대폰에서 찍은 것 (README의 "스크린샷") | 2~8장, 1920x1080 |
