# Mydex 0.13.0 포터블 배포

## 배포 가능 형태의 정의

Windows x64용 ZIP을 풀고 `Mydex.exe`를 직접 실행한다. 설치된 Codex, 전역 Node.js, 개발 작업 폴더가 필요하지 않다. Electron/Chromium, 웹 도구용 Node.js/npm 의존성, 공식 공개 Codex CLI와 도우미, ripgrep, 앱 소스, 라이선스 고지와 SHA-256 목록을 함께 제공한다. 개인 대화·프로젝트 등록·설정·브라우저 쿠키·키·모델 가중치·기본 절대 프로필 포인터는 넣지 않는다.

Mydex 실행기는 서명되지 않았고 설치 프로그램과 자동 업데이트는 제공하지 않는다. 이 ZIP의 동작 검증은 Windows 11 x64를 기준으로 한다. 다른 Windows 버전이나 다른 물리 PC/깨끗한 VM에서 검증한 것으로 간주하지 않는다.

## 시작

1. 쓰기 가능한 로컬 폴더에 **전체 ZIP**을 푼다. `Mydex.exe` 한 개만 다른 곳에 복사하지 않는다. Program Files, WindowsApps, 네트워크 공유나 링크 경로 대신 일반 로컬 폴더를 사용한다.
2. `Mydex.exe`를 실행한다. 계정 로그인은 없다.
3. 설정에서 실행 중인 로컬 **Responses API** 서버의 Base URL과 정확한 모델 ID를 입력하고 저장·연결 테스트를 한다. 현재 앱 설정은 Responses 프로토콜과 `127.0.0.1`/`::1` 루프백 서버를 지원하며, Chat Completions 전용 서버와 LAN 주소 직접 설정은 지원하지 않는다. 서버가 없거나 실패하면 오류를 표시하며 OpenAI 서버로 바꾸지 않는다.
4. 프로젝트 폴더를 추가하고 대화를 시작한다. Enter는 전송, Shift+Enter는 줄바꿈이다.

로컬 모델 서버와 모델은 별도로 설치하고 실행해야 한다. 서버·모델의 라이선스와 하드웨어 요구 사항도 별도다. 파일/셸 도구는 Windows PowerShell을 사용하며, Git 화면과 Git 명령에는 Git 설치와 PATH가 필요하다. 사용자 프로젝트의 언어·빌드 도구도 별도로 준비한다. 실행기에는 Windows의 .NET Framework 4 계열 런타임이 필요하다. 웹 도구가 외부 사이트를 방문하는 것과 로컬 모델 추론은 구별된다. 사이트 로그인과 승인 정책은 기존 앱의 동작을 따른다.

## 저장과 업데이트

처음 실행하면 EXE 옆의 `data`를 만든다. 대화·설정·첨부·Chromium 프로필과 사이트 쿠키가 이 폴더에 저장된다. `MYDEX_DATA_DIR`을 명시하면 그 경로가 우선한다. 배포 ZIP에는 `Mydex.default-data-dir`을 넣지 않는다. 앱을 사용한 뒤의 폴더에는 개인 데이터가 생기므로 다른 사람에게 다시 압축해 보내지 말고 최초 배포 ZIP을 공유한다.

업데이트 전 모든 Mydex 작업을 마치고 창을 닫는다. 기존 `data`를 개인 백업한 뒤 새 버전을 다른 폴더에 풀고, 새 EXE 옆에 자신의 `data`를 복사해 사용할 수 있다. 서로 다른 버전에서 같은 데이터를 동시에 열지 않는다. 자동 병합이나 원본 Codex 인증 정보 가져오기는 하지 않는다.

## 프로젝트와 대화 삭제

프로젝트 삭제는 앱의 등록 정보와 그 프로젝트에 속한 대화를 제거한다. 실제 프로젝트 폴더·소스 파일·Git 저장소는 삭제하지 않는다. 프로젝트명과 대화 수를 확인하고 최종 확인을 눌러야 하며, 실행 중 작업이 있으면 삭제를 거부한다. 검증할 수 있는 앱 소유 대화 JSONL과 다른 대화가 사용하지 않는 첨부를 정리한다. 다른 프로젝트가 사용하는 파일은 유지한다. 일부 정리 실패는 경고와 재시도 목록에 남긴다.

해당 프로젝트의 자동 작업 등록도 함께 제거한다. 브라우저 세션·사이트 쿠키와 웹 도구 설정은 프로젝트 삭제 대상이 아니며 보존한다.

프로젝트 파일·백업·내보낸 파일·네이티브 SQLite 색인은 삭제 대상이 아니다. 디스크 완전 소거 기능이 아니며, 앱 버전을 되돌려도 삭제한 본문은 복구되지 않는다.

프로젝트 삭제 이후 저장소에는 삭제 프로젝트를 다시 생성하지 않기 위한 새 메타데이터가 남는다. 이 저장소를 0.12.0에서 그대로 여는 롤백은 지원하지 않는다. 이전 실행기로 돌아가려면 **삭제 전 전체 `data` 백업**을 별도 경로로 복원해야 하며, 백업 시점 이후의 대화와 설정도 함께 되돌아간다. 실제 프로젝트 소스 파일은 이 앱 데이터 복구와 별개로 보존된다.

## 무결성과 소스

ZIP 바깥의 `.sha256` 파일로 ZIP 전체를 확인할 수 있다. 압축을 푼 폴더의 `SHA256SUMS.txt`는 그 파일 자체와 실행 후 생성되는 `data`를 제외한 배포 파일을 기록한다. `release-manifest.json`에는 상대 경로와 공개 출처만 기록하고 빌드 PC의 절대 개발 경로는 배포 manifest에서 제외한다. `SBOM.json`은 배포한 주요 구성 요소와 npm 의존성 목록이다.

`source/Mydex-0.13.0-source.zip`에는 앱 src/ui, 실행기·빌드 scripts, 테스트, 고지와 npm runtime recipe가 들어 있다. 모델 가중치나 개인 프로필은 없다. Mydex 자체에 대한 공개 오픈소스 라이선스를 임의로 정하지 않았으며 `LICENSE-Mydex.txt`를 확인한다. 공개 재사용 라이선스를 정하려면 소유자가 별도로 선택해야 한다.

재빌드는 Node.js 22 이상과 npm, Windows C# 컴파일러가 필요하다. 소스 ZIP을 빌드 작업 폴더 안에 푼 뒤 `scripts/prepare-distribution-inputs.ps1 -OutputRoot NEW_INPUTS`로 동봉한 runtime recipe의 정확한 공개 URL·SHA-256에 맞는 입력을 준비한다. 이 단계는 외부 GitHub/Node/npm 다운로드를 수행한다. 그다음 `node scripts/build-distribution.cjs --app-dir APP --out OUTPUT --native-runtime NEW_INPUTS/native --electron-runtime NEW_INPUTS/electron --web-runtime NEW_INPUTS/web --workspace-root BUILD_ROOT --work-dir PRIVATE_BUILD_LOGS`를 사용한다. 모든 입력·소스·출력은 빌드 작업 폴더 아래에서 서로 분리한다. 공개 native stage에는 `public-native-provenance.json`, `electron-provenance.json`, `node-provenance.json`과 해당 라이선스가 포함된다. 출력은 빈 새 폴더여야 하며 개인 데이터와 절대 프로필 sidecar가 있으면 패키징을 거부한다. 다운로드는 빌드 준비 단계이며 앱 추론 통신과 별개다.
