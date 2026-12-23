# meeting-recorder

**実験段階です。** まだ会議で使えるアプリではありません。いま入っているのは、手元の PC が「会議を録音しながら、その場で文字起こしする」負荷に耐えられるかを調べる計測キットです。

最終的には、オンライン会議の音声を PC の中だけで文字起こしし、議事録づくりにつなげるアプリを目指しています。

- 自分のマイクと、相手の音声（PC から出る音）を別々に録音します。イヤホンを使っていても録音できます。
- 会議に Bot を参加させたり、画面共有を操作したりする必要はありません。
- 音声認識も話者分離も PC の中で動きます。音声や文字起こしを外部に送りません。

## PC を調べる

初回は約 1.7 GB をダウンロードします。計測は 3 分間で、その後の処理に 1〜数分かかります。計測中はサンプルの日本語音声がスピーカーから流れます。自分と相手が交互に話す会議を想定し、無音の間は文字起こしを休みます。

### Windows 10 / 11

PowerShell を開いて、次の 1 行を実行してください。

```powershell
irm https://raw.githubusercontent.com/artifactshare/meeting-recorder/main/scripts/check.ps1 | iex
```

内蔵 GPU で試すときは、先に `$env:MEETING_RECORDER_DEVICE = 'vulkan'` を実行します。`'cpu,vulkan'` にすると、CPU と内蔵 GPU を続けて測ります。計測の長さは `$env:MEETING_RECORDER_ARGS = '--seconds 600'` のように変えられます。

### Mac（Apple シリコン、macOS 14.6 以降）

ターミナルで次の 1 行を実行してください。マイクとシステム音声の録音を許可するか聞かれたら、許可します。

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/artifactshare/meeting-recorder/main/scripts/check.sh)
```

### 結果の見方

終わると結果のフォルダが開きます。

| ファイル | 中身 |
| --- | --- |
| `summary.txt` | ○ と × の判定 |
| `report.json` | 詳しい測定値と、30 秒ごとの負荷と遅れ。PC の型番と、使った音声機器の名前を含みます |
| `audio/`、`text/` | 録音した音声と、その文字起こし |

`audio/` と `text/` には計測中のマイクの音が入ります。結果を人に渡すときは `summary.txt` と `report.json` だけにしてください。

macOS 26 以降の Mac では、macOS に入っている音声認識も同じ音声で測り、結果を並べて出します。日本語の認識モデルがまだ Mac に入っていなければ、Apple から自動でダウンロードされます。

判定の目安は、録音が途切れないこと、文字起こしの遅れが 3 秒以内であること、会議後の処理が会議時間の半分以内で終わることです。

### 片付け

次のフォルダを削除すると、ダウンロードしたものも結果もすべて消えます。

- Windows: `%LOCALAPPDATA%\meeting-recorder-check`
- Mac: `~/Library/Application Support/meeting-recorder-check`

## 開発

Rust の安定版が必要です。Linux では `libasound2-dev` も入れてください。Linux で動くのは音声認識の計測（`check --no-record`）だけで、相手の音声の録音には対応していません。

```bash
cargo test
cargo run --release -- record --out results/audio   # 別の端末で stop results/audio を実行すると止まる
cargo run --release -- transcribe results/audio --engine cpu=<NeMo-Speech.cpp のフォルダ> --models <モデルのフォルダ>
```

アプリの画面は `app/` にあります。Node.js と pnpm が必要です。録音と文字起こしは、同じフォルダに置いた `meeting-recorder` を起動して行います。

```bash
cd app
pnpm install
cargo build --workspace   # app/src-tauri と meeting-recorder を target/debug に作る
pnpm tauri dev
```

Mac で macOS 標準の音声認識を使うとき（`--engine macos`）や測るときは、補助プログラムを同じフォルダに作ります。Xcode 26 以降が必要です。

```bash
xcrun swiftc -O -parse-as-library -swift-version 5 -target arm64-apple-macos14.6 macos/speech.swift -o target/release/macos-speech
```

## ライセンス

[MIT](LICENSE)。セットアップ時にダウンロードするモデルなどのライセンスは [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) にまとめています。
