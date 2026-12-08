# Mydex 0.17.1 포터블 배포

## 배포 가능 형태의 정의

Windows x64용 ZIP을 풀고 `Mydex.exe`를 직접 실행한다. 설치된 Codex, 전역 Node.js, 개발 작업 폴더가 필요하지 않다. Electron/Chromium, 웹 도구용 Node.js/npm 의존성, 공식 공개 Codex CLI와 도우미, ripgrep, 앱 소스, 라이선스 고지와 SHA-256 목록을 함께 제공한다. 개인 대화·프로젝트 등록·설정·브라우저 쿠키·키·모델 가중치·기본 절대 프로필 포인터는 넣지 않는다.

Mydex 실행기는 서명되지 않았고 설치 프로그램과 자동 업데이트는 제공하지 않는다. 이 ZIP의 동작 검증은 Windows 11 x64를 기준으로 한다. 다른 Windows 버전이나 다른 물리 PC/깨끗한 VM에서 검증한 것으로 간주하지 않는다.

## 시작

1. 쓰기 가능한 로컬 폴더에 **전체 ZIP**을 푼다. `Mydex.exe` 한 개만 다른 곳에 복사하지 않는다. Program Files, WindowsApps, 네트워크 공유나 링크 경로 대신 일반 로컬 폴더를 사용한다.
2. `Mydex.exe`를 실행한다. 계정 로그인은 없다.
3. 설정에서 실행 중인 로컬 **Responses API** 서버의 Base URL과 정확한 모델 ID를 입력하고 저장·연결 테스트를 한다. 현재 앱 설정은 Responses 프로토콜과 `127.0.0.1`/`::1` 루프백 서버를 지원하며, Chat Completions 전용 서버와 LAN 주소 직접 설정은 지원하지 않는다. 서버가 없거나 실패하면 오류를 표시하며 OpenAI 서버로 바꾸지 않는다.
4. 첫 화면에서 대화 기록을 확인한다. 기존 폴더를 옮겼다면 대화에서 새 경로를 연결한다. 새 작업은 프로젝트 폴더를 추가하고 대화를 시작한다. Enter는 전송, Shift+Enter는 줄바꿈이다.

로컬 모델 서버와 모델은 별도로 설치하고 실행해야 한다. 서버·모델의 라이선스와 하드웨어 요구 사항도 별도다. 파일/셸 도구는 Windows PowerShell을 사용하며, Git 화면과 Git 명령에는 Git 설치와 PATH가 필요하다. 사용자 프로젝트의 언어·빌드 도구도 별도로 준비한다. 실행기에는 Windows의 .NET Framework 4.6.2 이상 런타임이 필요하다. 웹 도구가 외부 사이트를 방문하는 것과 로컬 모델 추론은 구별된다. 사이트 로그인과 승인 정책은 기존 앱의 동작을 따른다.

## 브라우저 직접 조작과 외부 탭 공유

웹 패널에서 **내 직접 조작**을 누르면 에이전트 브라우저 작업이 멈추고 사용자가 현재 Chromium 탭을 직접 다룬다. **에이전트에 돌려주기**로 자동 제어를 재개한다.

외부 Chrome/Edge 탭 연결은 배포 폴더의 `browser-extension/`을 사용한다. `chrome://extensions` 또는 `edge://extensions`를 열어 개발자 모드를 켜고 **압축해제된 확장 프로그램을 로드**를 선택해 이 폴더를 불러온다. 외부 사이트 탭에서 확장 프로그램 아이콘을 누르면 공유 창이 열리며, Mydex 웹 패널의 **외부 탭 연결**에서 발급한 코드를 입력한다. 코드는 UI에만 표시되고 약 2분 뒤 만료된다. 연결된 사이트 origin 하나에 묶이고 사용자가 해제하거나 프로젝트가 바뀌면 연결이 폐기된다.

이 공유 범위는 선택한 탭의 최상위 프레임 텍스트와 최대 60개의 일반 버튼·링크·텍스트 입력 컨트롤이다. 비밀번호, 일회용 코드, 결제 정보와 iframe은 제외한다. 공유 도구는 `browser_read`와 사용자가 확장 프로그램 창에서 매번 승인하는 `browser_click`/`browser_fill`뿐이다. 화면 캡처, 키 입력, 업로드, 다운로드, 외부 탭 탐색은 지원하지 않는다. 일반 브라우저 로그인은 사용자가 직접 수행하고, 페이지 콘텐츠를 공유할지 선택한다. 이 확장은 `activeTab` 권한으로 아이콘을 누른 해당 탭에만 접근하며, 선택 탭을 `chrome.scripting`으로 읽는다. 연결은 `127.0.0.1`에만 열리고 bearer 코드가 만료되며, 확장 창은 페이지의 `window.opener`나 `postMessage`를 사용하지 않는다.

사이트가 승인한 팝업은 주소를 검사한 뒤 GET으로 별도의 Mydex 관리 탭을 만든다. 원래 페이지의 `window.opener`는 제공하지 않으며 `postMessage` 브리지는 없습니다. 팝업 origin은 정확히 승인한 HTTP(S) 출처만 허용한다. WebSocket origin은 scheme을 포함한 `ws://host:port` 또는 `wss://host:port`로 지정한다.

프로젝트 다운로드는 기본적으로 꺼져 있다. 켜면 브라우저 파일을 임시 staging에 받은 뒤 프로젝트의 `Mydex-downloads/` 안에 덮어쓰지 않고 게시한다. 한 파일은 최대 64 MiB다. `browser_read` 진단은 최근 최대 16개의 `actionDiagnostics.recentConsole` 경고/오류와 `actionDiagnostics.failedRequests`의 HTTP 상태 또는 전송 실패·경로를 보여준다. 기록에는 쿼리 문자열, 헤더, 요청/응답 본문이 포함되지 않는다. 비동기 사이트 이벤트는 직전 동작에 완벽하게 귀속되지 않을 수 있다.

## 로컬 프로젝트와 IDE

포터블 폴더의 `Mydex-IDE.vsix`를 VS Code의 **Extensions: Install from VSIX**로 설치하세요. PC의 Mydex와 VS Code에서 같은 폴더를 열고 **파일 → VS Code 연결**에서 생성한 코드를 VS Code의 **Mydex: 로컬 대화 연결**에 입력합니다. IDE에서 **Mydex: 현재 대화 열기**, **Mydex: 현재 대화에 메시지 보내기**를 사용할 수 있습니다. 프로젝트를 바꾸거나 연결을 해제하면 기존 코드와 연결 권한이 폐기됩니다.

새 worktree는 현재 저장소와 나란한 `.mydex-worktrees` 아래에 생성됩니다. 인계 전에 양쪽 경로와 변경 상태를 확인합니다. 대화에 연결한 PowerShell은 앱의 프로젝트 샌드박스에서 실행되며, 입력과 터미널 크기 변경을 지원합니다. 사용 중인 세션은 앱 종료와 함께 끝납니다. 자동화의 요일과 시각은 PC의 현지 시간대를 따릅니다.

## 저장과 업데이트

Mydex.exe는 현재 Windows 계정의 `%LOCALAPPDATA%\Mydex\data`를 기본 프로필로 사용한다. 파일 탐색기 주소창에 이 경로를 입력하면 데이터 폴더를 열 수 있다. USB나 다른 폴더에서 실행하거나 새 버전의 ZIP을 풀어도 같은 계정에서 같은 대화를 연다.

0.17.0 또는 그 이전 버전을 사용했다면 기존 Mydex 창을 닫고 새 EXE를 실행한다. 새 기본 프로필을 처음 만들 때 EXE 옆의 `data`, 같은 상위 폴더의 `Mydex-0.17.0-Desktop/data`, `Qwen-Mydex/data`, `Mydex-0.16.2-Desktop/data` 순서로 이전 기록을 확인한다. 기존 대화 목록이 있는 프로필 한 곳의 기록을 복사하며, 원래 프로필을 보존한다. 이미 사용 중인 AppData 프로필에는 다른 기록을 자동으로 섞지 않는다.

별도 프로필이나 USB에 기록을 함께 보관하려면 `MYDEX_DATA_DIR`에 원하는 로컬 데이터 폴더를 지정한 뒤 실행한다. 배포 ZIP에는 개인 경로가 들어 있는 sidecar를 넣지 않는다. 다른 PC 또는 다른 Windows 계정으로 옮길 때는 앱을 종료하고 데이터 폴더 전체를 백업해 새 계정의 비어 있는 기본 위치에 복사하거나, 복사본을 `MYDEX_DATA_DIR`로 지정한다. 프로젝트 소스는 별도로 옮기고 대화에서 새 폴더를 연결한다.

## 프로젝트와 대화 삭제

프로젝트 삭제는 앱의 등록 정보와 그 프로젝트에 속한 대화를 제거한다. 실제 프로젝트 폴더·소스 파일·Git 저장소는 삭제하지 않는다. 프로젝트명과 대화 수를 확인하고 최종 확인을 눌러야 하며, 실행 중 작업이 있으면 삭제를 거부한다. 검증할 수 있는 앱 소유 대화 JSONL과 다른 대화가 사용하지 않는 첨부를 정리한다. 다른 프로젝트가 사용하는 파일은 유지한다. 일부 정리 실패는 경고와 재시도 목록에 남긴다.

해당 프로젝트의 자동 작업 등록도 함께 제거한다. 브라우저 세션·사이트 쿠키와 웹 도구 설정은 프로젝트 삭제 대상이 아니며 보존한다.

프로젝트 파일·백업·내보낸 파일·네이티브 SQLite 색인은 삭제 대상이 아니다. 디스크 완전 소거 기능이 아니며, 앱 버전을 되돌려도 삭제한 본문은 복구되지 않는다.

프로젝트 삭제 이후 저장소에는 삭제 프로젝트를 다시 생성하지 않기 위한 새 메타데이터가 남는다. 이 저장소를 0.12.0에서 그대로 여는 롤백은 지원하지 않는다. 이전 실행기로 돌아가려면 **삭제 전 전체 `data` 백업**을 별도 경로로 복원해야 하며, 백업 시점 이후의 대화와 설정도 함께 되돌아간다. 실제 프로젝트 소스 파일은 이 앱 데이터 복구와 별개로 보존된다.

## 무결성과 소스

ZIP 바깥의 `.sha256` 파일로 ZIP 전체를 확인할 수 있다. 압축을 푼 폴더의 `SHA256SUMS.txt`는 그 파일 자체와 실행 후 생성되는 `data`를 제외한 배포 파일을 기록한다. `release-manifest.json`에는 상대 경로와 공개 출처만 기록하고 빌드 PC의 절대 개발 경로는 배포 manifest에서 제외한다. `SBOM.json`은 배포한 주요 구성 요소와 npm 의존성 목록이다.

`source/Mydex-0.17.1-source.zip`에는 앱 src/ui, 실행기·빌드 scripts, 테스트, `browser-extension/`의 네 파일, 고지와 npm runtime recipe가 들어 있다. 모델 가중치나 개인 프로필은 없다. Mydex 자체에 대한 공개 오픈소스 라이선스를 임의로 정하지 않았으며 `LICENSE-Mydex.txt`를 확인한다. 공개 재사용 라이선스를 정하려면 소유자가 별도로 선택해야 한다.

재빌드는 Node.js 22 이상과 npm, Windows C# 컴파일러가 필요하다. 소스 ZIP을 빌드 작업 폴더 안에 푼 뒤 `scripts/prepare-distribution-inputs.ps1 -OutputRoot NEW_INPUTS`로 동봉한 runtime recipe의 정확한 공개 URL·SHA-256에 맞는 입력을 준비한다. 이 단계는 외부 GitHub/Node/npm 다운로드를 수행한다. 그다음 `node scripts/build-distribution.cjs --app-dir APP --out OUTPUT --native-runtime NEW_INPUTS/native --electron-runtime NEW_INPUTS/electron --web-runtime NEW_INPUTS/web --workspace-root BUILD_ROOT --work-dir PRIVATE_BUILD_LOGS`를 사용한다. 모든 입력·소스·출력은 빌드 작업 폴더 아래에서 서로 분리한다. 공개 native stage에는 `public-native-provenance.json`, `electron-provenance.json`, `node-provenance.json`과 해당 라이선스가 포함된다. 출력은 빈 새 폴더여야 하며 개인 데이터와 절대 프로필 sidecar가 있으면 패키징을 거부한다. 다운로드는 빌드 준비 단계이며 앱 추론 통신과 별개다.
