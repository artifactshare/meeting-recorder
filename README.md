# meeting-recorder

**実験段階です。** まだ会議で使えるアプリではありません。いま入っているのは、手元の PC が「会議を録音しながら、その場で文字起こしする」負荷に耐えられるかを調べる計測キットです。

最終的には、オンライン会議の音声を PC の中だけで文字起こしし、議事録づくりにつなげるアプリを目指しています。

- 自分のマイクと、相手の音声（PC から出る音）を別々に録音します。イヤホンを使っていても録音できます。
- 会議に Bot を参加させたり、画面共有を操作したりする必要はありません。
- 音声認識も話者分離も PC の中で動きます。音声や文字起こしを外部に送りません。

## PC を調べる

初回は約 1.7 GB をダウンロードします。計測は 3 分間で、その後の処理に 1〜数分かかります。計測中はサンプルの日本語音声がスピーカーから流れます。

### Windows 10 / 11

PowerShell を開いて、次の 1 行を実行してください。

```powershell
irm https://raw.githubusercontent.com/artifactshare/meeting-recorder/main/scripts/check.ps1 | iex
```

内蔵 GPU で試すときは、先に `$env:MEETING_RECORDER_DEVICE = 'vulkan'` を実行します。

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
| `report.json` | 詳しい測定値。PC の型番と、使った音声機器の名前を含みます |
| `audio/`、`text/` | 録音した音声と、その文字起こし |

`audio/` と `text/` には計測中のマイクの音が入ります。結果を人に渡すときは `summary.txt` と `report.json` だけにしてください。

判定の目安は、録音が途切れないこと、文字起こしの遅れが 3 秒以内であること、会議後の処理が会議時間の半分以内で終わることです。

### 片付け

次のフォルダを削除すると、ダウンロードしたものも結果もすべて消えます。

- Windows: `%LOCALAPPDATA%\meeting-recorder-check`
- Mac: `~/Library/Application Support/meeting-recorder-check`

## 開発

Rust の安定版が必要です。Linux では `libasound2-dev` も入れてください。Linux で動くのは音声認識の計測（`check --no-record`）だけで、相手の音声の録音には対応していません。

```bash
cargo test
cargo run --release -- record --seconds 30 --out results/audio
```

## ライセンス

[MIT](LICENSE)。セットアップ時にダウンロードするモデルなどのライセンスは [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) にまとめています。
