<!-- 埋め込み図（image1–6）のバイナリは省略。本文・表・Mermaidは原文どおり。出典: Googleドキュメント 1G7N2cyr5mNCKG8GwzX8dmS-z29VTRFvzkDyBvw8dsGM、2026-12-03 取得。 -->

# FELSTUNING 完成形・統合要件定義書

## FELSMATA 事業構想・プロダクト仕様・技術アーキテクチャ \| v1.0 \| 2026年12月3日

内部開発用・設計案。Yレポート第1報（2026年11月29日）を事業方針の一次資料、FigJamの緑色付箋46枚を追加要件の基礎、12月3日のチャットを完成形の技術設計案とする。原資料に記載された方針と、設計者による提案・未検証の実装候補を区別する。

# 1\. 事業の背景・目的

Vision：誰もが心身ともに良好な状態で，自分のパフォーマンスを発揮し続けられる社会。Mission：ライフログの活用により，巨額の経済損失を生む無理な働き方と不規則な生活習慣そのものを変える。健康寿命延伸は創業者のライフワークであり、FELSMATAがまず直接解決するのは現役世代のプレゼンティーズム。タスク配分と会議負荷調整で余裕をつくり、健康的な生活習慣の定着へつなげる。長期的な健康効果は仮説であり、短期検証で証明できるとは扱わない。

| 背景指標（Yレポート §1） | 数値・意味 |
| :---- | :---- |
| 健康寿命と平均寿命の差 | 男性8.49年、女性11.63年（令和4年値） |
| 健康課題の経済損失 | 女性特有3.4兆円、男性特有1.2兆円 |
| メンタル不調関連 | プレゼンティーズム7.3兆円、アブセンティーズム0.29兆円 |
| 睡眠不足 | 最大1,380億ドル、GDP比2.92%（RAND推計） |
| 生産性 | 集中力維持・アウトプットの質と効率 |

数値は報告書の引用値であり、新たな市場規模推計ではない。経済損失は重複し得るため合算しない。政府のライフログ活用ヘルスケア戦略は追い風であって、需要・支払意思の実証とは別である。

# 2\. 顧客課題・レバレッジポイント

初期ターゲットは橋崎（N=1）。やりたいこと・やらなければならないこと・健康の維持の両立が困難。個人要因はタスクの把握漏れ、工数の過小評価、現在の娯楽を優先すること、締切直前のAIポン出し、深夜SNS、生活リズムの乱れ。周辺環境要因は活動・会議の多さ、責任感による辞退困難、友人との予定等。健康課題自体の診断・治療は対象外。喫煙は本レポートの初期介入対象外。友人との付き合いは尊重し、夜遊び後は責めずにリカバリーする。

## 負のスパイラルと介入点

図1｜負のスパイラルと介入点  
![][image1]  
flowchart TD  
 A\[タスク把握漏れ・工数過小評価\] \--\> B\[締切直前・夜間への集中\]  
 B \--\> C\[睡眠不足・生活リズムの乱れ\]  
 C \--\> D\[日中の不調・集中力低下\]  
 D \--\> E\[着手遅延・タスク滞留\]  
 E \--\> B  
 F\[FELSTUNING：収集・配置・着手支援\] \--\> A  
 F \--\> E  
 G\[ブッチング：外部負荷調整\] \--\> B  
タスクとは締切・成果物があり、講義やMTG以外の時間で処理する必要のある業務。講義・MTG・本人が守りたい私的予定は原則固定し、可処分時間を変数にする。計画可能な範囲での先延ばしと、そもそも物理的に処理不能な負荷を区別する。

| ケース | アプローチ |
| :---- | :---- |
| 処理可能だが着手・配分が不適切 | FELSTUNING：収集・工数推定・計画・MVA・介入・再計画 |
| 処理能力に対して負荷過剰 | ブッチング：予兆・本人判断・外部予定や担当・締切調整 |
| 既存手段 | 紙の手帳・友人・汎用AIの入力忘れ、受動性、文脈不足、外部連携不足を補完 |

# 3\. プロダクトの完成形・設計原則

FELSTUNINGは生活文脈・生体情報・タスクを統合し、収集→構造化→最適配置→事前準備→実行支援→結果学習→再計画を閉ループで行う。ブッチングは個人の努力だけでは解決不能な負荷を調整する。外部AIには資料・要点・事前リサーチを任せ、本人による思考や質の高いアウトプットを支援する。生体情報はコアの補助変数であり、データなしでもタスク管理を継続する。

| 原則 | 具体化 |
| :---- | :---- |
| 責めない | リカバリー優先。余暇・友人・休息を守る |
| 低負担入力 | 通話・録音・カレンダー・手動入力 |
| 価値ある通話 | 詰問せずリマインド・構造化・実行支援・計画更新 |
| 自律性と同意 | 本人が介入停止・修正、外部連絡は明示承認 |
| Privacy by design | 会話・感情・録音の端末内処理保存を優先、必要最小限同期 |
| 非医療・不確実性 | 診断しない。欠測・鮮度・確信度管理、必要時は医療相談 |
| 行動変容 | CREATE（Cue, React, Evaluate, Ability, Timing, Execute）、MVA、SNS阻害要因のブロック。経験学習は別ループ |
| インセンティブ | キャラクター成長方式を見直し。無理を誘発しない動機付け・将来金銭報酬を検証 |

競合の位置づけ：Notion/Todoist等はタスク管理、Oura/Lifestack等は体調可視化、Motion/Reclaim等は予定調整、汎用AIは実行力に強みがある。FELSTUNINGの仮説的UVPは能動的な通話・録音、コンディション連動の再配置、MVA・SNS遮断、外部AIとの連携、ブッチングまで統合する体験。各競合の機能は更新され得るため、優位性の断定はしない。

# 4\. 完成形の機能要件台帳

P0＝基盤・コア、P1＝主要拡張、P2＝高度化・検証。前チャットの286項目をID別に再掲し、Yレポートとの整合のため末尾に追加要件を設ける。優先度は設計案であり実装済みの意味ではない。

## ON｜オンボーディング・ユーザー理解（13項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P0 | ON-01　Apple・Google認証 ON-02　HealthKit権限 ON-03　カレンダー連携 ON-04　通知・マイク・位置権限 ON-05　起床就寝時刻 ON-07　悩みヒアリング ON-09　通話可能時間 ON-13　生体・文脈利用範囲 |
| P1 | ON-06　生活拠点 ON-08　やりたいこと・長期目標 ON-10　介入頻度・積極性 ON-11　声・話し方・キャラクター設定 ON-12　初期ベースライン |

## TC｜タスク収集・認識（21項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P0 | TC-01　手動登録 TC-02　通話から抽出 TC-14　カレンダー・リマインダー同期 TC-15　重複検出統合 TC-16　抽出結果確認修正 TC-17　曖昧な締切等の質問 |
| P1 | TC-03　Watch短時間録音 TC-04　自動文字起こし TC-05　タスク・締切抽出 TC-07　ウォッチフェイス起動 TC-08　iPhoneウィジェット TC-09　Siri・ショートカット TC-10　共有シート TC-11　メールから候補抽出 TC-12　PDF・画像・スクリーンショット抽出 TC-13　授業会議後入力促進 TC-18　抜け漏れ確認 TC-19　繰返し認識 TC-20　自他タスク識別 TC-21　発生源・資料保存 |
| P2 | TC-06　指ジェスチャー録音起動 |

## TM｜タスク管理・構造化（18項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P0 | TM-01　名称・詳細・締切・優先度 TM-02　状態管理 TM-03　プロジェクト TM-04　サブタスク分解 TM-06　工数推定 TM-10　締切変更可否 TM-11　分割可否 TM-14　実作業時間 TM-18　重要度・緊急度 |
| P1 | TM-05　依存関係 TM-07　認知負荷推定 TM-08　身体負荷分類 TM-09　場所・必要機材 TM-12　他者依存 TM-13　関連資料・URL・ファイル TM-15　工数の個人補正 TM-16　長期目標との紐付け TM-17　委任・AI実行可能性 |

## CX｜生活文脈（18項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P0 | CX-01　Google Calendar CX-02　Apple Calendar CX-03　授業会議勤務時間 CX-04　カレンダー外の個人予定 CX-05　空き時間 CX-17　個人予定余暇保護 |
| P1 | CX-06　現在地 CX-07　滞在場所推定 CX-08　移動時間・手段 CX-09　時間帯別行動傾向 CX-10　通話可能状況 CX-11　睡眠食事入浴習慣 CX-14　集中モード状態 CX-18　時差休日不規則予定 |
| P2 | CX-12　カフェイン記録 CX-13　天候・外気温 CX-15　デバイス利用文脈 CX-16　将来文脈予測 |

## HL｜生体情報・コンディション（23項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P0 | HL-01　HealthKit睡眠 HL-02　睡眠開始終了 HL-03　睡眠時間段階 HL-04　睡眠規則性 HL-05　平常時比較 HL-06　HRV取得 HL-09　HRV個人基準 HL-11　主観疲労 HL-18　欠測異常検知 |
| P1 | HL-07　安静時心拍 HL-08　心拍時系列 HL-10　ストレス傾向 HL-12　主観ストレス HL-13　主観による補正 HL-16　時間帯別コンディション HL-19　確信度 HL-20　Oura・Garmin等 HL-21　重複排除 HL-22　測定方式差 HL-23　体調変化履歴 |
| P2 | HL-14　生理周期等任意情報 HL-15　歩数活動量 HL-17　将来疲労回復予測 |

## PL｜タスク配置・再計画（26項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P0 | PL-01　締切逆算 PL-02　固定予定回避 PL-03　工数に応じた枠 PL-04　複数日分散 PL-07　体調考慮 PL-10　睡眠時間確保 PL-11　食事休息 PL-12　余暇・やりたいこと PL-13　バッファ PL-16　緊急タスク再配置 PL-17　遅延再配置 PL-19　本人修正固定 PL-21　カレンダー反映 PL-24　キャパオーバー検出 |
| P1 | PL-05　依存関係 PL-06　認知負荷対応 PL-08　移動時間 PL-09　場所機材 PL-14　高負荷連続回避 PL-15　切替コスト PL-18　体調変化再配置 PL-20　配置理由 PL-22　計画変更履歴 PL-23　締切超過予測 PL-25　締切変更委任提案 PL-26　過度な再配置抑制 |

## JI｜JITAI・介入判断（20項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P0 | JI-01　開始予定時刻検知 JI-02　未着手遅延検知 JI-05　必要性判定 JI-06　実行可能性 JI-07　介入受容性 JI-10　会議授業睡眠中抑制 JI-11　クールダウン JI-12　過剰通知防止 JI-19　判断理由記録 JI-20　介入停止休止 |
| P1 | JI-03　ストレス介入候補 JI-04　体調変化介入候補 JI-08　通話通知ハプティクス選択 JI-09　内容強度調整 JI-13　応答拒否無応答学習 JI-14　効果的介入学習 |
| P2 | JI-15　介入疲労推定 JI-16　介入ありなし比較 JI-17　SNS先延ばし介入 JI-18　動機付け最適化 |

## VC｜音声通話・対話AI（25項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P0 | VC-01　能動的通話提案着信UX VC-02　ユーザー開始 VC-03　リアルタイムSTT VC-04　音声生成 VC-05　ターンテイキング VC-06　割込み VC-07　目的別対話制御 VC-09　現在予定生体参照 VC-10　タスク登録 VC-11　再配置 VC-12　進捗確認 VC-13　主観体調聴取 VC-16　共感と具体提案 VC-17　着手後押し VC-18　リカバリー VC-19　ツール呼出 VC-20　要約実行事項保存 VC-21　失敗時通知チャット VC-23　内容確認削除 |
| P1 | VC-08　過去会話記憶 VC-14　不応答理由学習 VC-15　開始会話多様化 VC-22　モデルフォールバック VC-24　品質遅延測定 VC-25　対話スタイル適応 |

## EX｜タスク実行支援（17項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P0 | EX-01　今やるタスク EX-02　次の具体アクション EX-03　開始完了 EX-04　作業時間測定 EX-11　計画実工数比較 EX-13　完了報告振り返り EX-15　健康を犠牲にした作業抑制 |
| P1 | EX-05　Watch進捗更新 EX-06　集中タイマー EX-07　Live Activities EX-08　集中モード EX-09　資料アクセス EX-10　中断再開 EX-12　遅延時再分解 EX-14　休息提案 |
| P2 | EX-16　SNS利用制限 EX-17　報酬達成演出 |

## AG｜外部AIエージェント（19項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P1 | AG-01　MCPサーバー AG-02　タスク情報公開 AG-03　実行予定公開 AG-04　最小文脈公開 AG-05　関連資料公開 AG-06　事前準備依頼 AG-07　資料収集調査 AG-08　草案作成 AG-09　手順要点整理 AG-10　対応機能管理 AG-12　結果受信 AG-13　タスク紐付け AG-14　進捗失敗再試行 AG-15　操作権限 AG-16　承認制御 AG-17　外部AIタスク追加提案 |
| P2 | AG-11　エージェント選択 AG-18　Mac mini連携 AG-19　作業分担オーケストレーション |

## BT｜ブッチングとの接続（14項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P0 | BT-01　総工数可処分時間比較 |
| P1 | BT-02　処理能力推定 BT-03　キャパオーバー予兆 BT-04　締切超過リスク BT-05　会議欠席延期提案 BT-06　委任再分配 BT-07　締切変更 BT-08　欠席遅延文生成 BT-09　外部連絡前承認 BT-10　Slackメール BT-11　調整後再計算 BT-13　共有制限 BT-14　外部調整履歴 |
| P2 | BT-12　チーム負荷可視化 |

## ME｜パーソナライズ・長期記憶（18項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P0 | ME-01　構造化プロフィール ME-02　通話要約記憶抽出 ME-13　出所日時 ME-15　本人修正削除 |
| P1 | ME-03　会話横断記憶 ME-04　生活パターン ME-05　種別実工数学習 ME-07　時間帯と効率 ME-08　通知通話反応 ME-10　好み価値観 ME-11　矛盾検知 ME-12　古い情報更新無効化 ME-14　確信度 ME-16　外部AI共有範囲 ME-17　基準値更新 |
| P2 | ME-06　体調と効率の関係 ME-09　先延ばし要因 ME-18　介入最適化 |

## UI｜ダッシュボード・可視化（17項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P0 | UI-01　今日の予定タスク UI-02　今やること UI-03　コンディション UI-04　週間カレンダー UI-05　タスク一覧Inbox |
| P1 | UI-06　計画変更理由 UI-07　睡眠リズム疲労 UI-08　完了率 UI-09　生活時間配分 UI-10　計画実績差 UI-11　キャパオーバーリスク UI-12　AI進捗 UI-13　週次月次振り返り UI-14　介入履歴効果 UI-15　Watchアプリ UI-16　ウィジェット・コンプリケーション UI-17　Live Activities |

## SC｜セキュリティ・プライバシー（19項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P0 | SC-01　ユーザー別アクセス SC-02　通信保存暗号化 SC-03　Keychain SC-04　生体とタスク分離 SC-05　録音文字起こし保存期間 SC-06　目的別同意 SC-07　削除エクスポート SC-08　外部AI送信最小化 SC-10　OAuthトークン SC-11　APIキーシークレット SC-12　AI操作監査 SC-13　プロンプトインジェクション対策 SC-14　高リスク承認 SC-16　退会消去 SC-17　録音明示停止 SC-19　バックアップ復旧 |
| P1 | SC-09　MCP細粒度権限 SC-15　機微情報端末内処理（YR-01でP0へ変更） SC-18　漏洩異常検知 |

## OP｜運用・検証・サービス管理（18項目）

| 優先度 | 機能要件（個別ID） |
| :---- | :---- |
| P0 | OP-01　クラッシュ監視 OP-02　API障害監視 OP-03　音声品質監視 OP-04　AIコスト OP-05　モデルプロンプト版 OP-06　介入アルゴリズム版 OP-11　N=1検証 OP-13　同期再試行 OP-15　重複処理通知防止 OP-18　不具合フィードバック |
| P1 | OP-07　AI応答評価 OP-08　配置評価 OP-09　機能フラグ OP-14　オフライン登録 OP-16　課金 OP-17　管理者画面 |
| P2 | OP-10　A/B試験 OP-12　マイクロランダム化試験 |

## Yレポート起点の追加・修正要件

| ID・優先度 | 仕様・受入条件 |
| :---- | :---- |
| YR-01 P0 | 会話・感情・工数履歴は端末内を原則。目的別同意・同期最小化。SC-15をP0化 |
| YR-02 P0 | 生体欠損日は通話で就寝時刻・体調を補完し、計画継続 |
| YR-03 P1 | Watch残量取得、充電通知、入浴充電ルーティン。シャワー派は実験 |
| YR-04 P0 | MVA：資料を開く等の最小行動 |
| YR-05 P1 | 本人同意のもとFamilyControls/ManagedSettings/DeviceActivityでSNS遮断、OS制約と代替UX |
| YR-06 P2 | 深夜SNS連続視聴抑制・測定 |
| YR-07 P0 | ブッチング予兆→本人判断→承認後出欠変更・送信 |
| YR-08 P1 | 辞退文生成は根拠・閾値・品質確認。不足時本人入力。休息妨げない |
| YR-09 P1 | 辞退後の配分・集中・罪悪感・休息検証 |
| YR-10 P2 | 金銭報酬の原資・交換条件・過労防止・不正防止、キャラ成長強制なし |
| YR-11 P0 | 異常傾向継続時は医療相談勧奨。診断・安全保証なし |
| YR-12 P1 | 録音同意、機密会議録音禁止、企業ポリシー、音声破棄 |
| YR-13 P2 | 将来の音声食事記録・栄養・運動・受診勧奨 |
| YR-14 P1 | 固定勤務・家事育児・職場制約と退勤後リカバリー |
| YR-15 P1 | AIとの段階的な壁打ち、ポン出し回避、成果物品質評価 |

# 5\. 技術アーキテクチャ

推奨：Swift/SwiftUIのAppleネイティブアプリ、Cloudflareのイベント駆動型モジュラーモノリス、Supabaseの共通データ基盤、Python計算・音声ワーカー。初期は既存構成を活かし、必要な処理のみコンテナに切り出す。Google Workspace・外部エージェントのAPI条件は最新規約の確認が必要。

## システム全体構成

図2｜システム全体構成  
![][image2]  
flowchart TD  
 subgraph Apple\["Apple Ecosystem"\]  
 W\[Watch: SwiftUI・HealthKit・録音\] \--\> P\[iPhone / Mac / iPad: SwiftUI\]  
 P \<--\> L\[端末内DB・SpeechAnalyzer・Core ML\]  
 end  
 subgraph Cloudflare  
 API\[Workers / Hono / Auth Gateway\] \--\> Q\[Queues / Workflows / Cron\]  
 API \<--\> DO\[Durable Objects\]  
 Q \--\> C\[Task / Context / Condition Engine\]  
 API \--\> C  
 API \--\> AI\[AI Gateway\]  
 end  
 subgraph Supabase  
 D\[(PostgreSQL・RLS・pgvector・Auth・Storage)\]  
 RT\[Realtime\]  
 end  
 subgraph Python\["Python Compute"\]  
 PL\[Planning: FastAPI / OR-Tools\]  
 V\[Voice: Pipecat / LiveKit\]  
 ST\[NumPy / SciPy / scikit-learn\]  
 end  
 P \<--\> API  
 API \<--\> D  
 D \<--\> C  
 C \--\> PL  
 C \<--\> ST  
 PL \--\> J\[JITAI / Butching\]  
 PL \--\> D  
 J \--\> N\[APNs\]  
 N \--\> P  
 P \<--\>\|WebRTC\| V  
 V \--\> API  
 AI \--\> M\[LLM / 音声モデル\]  
 PL \--\> A\[Agent Gateway / MCP\]  
 A \<-.-\> X\[外部AI：対応条件付き\]  
 J \--\> Y\[Calendar / Slack: 承認後\]  
 D \--\> RT  
 RT \--\> P

| レイヤー | 技術・役割 |
| :---- | :---- |
| Apple | Swift、SwiftUI、Swift Concurrency、SwiftData/GRDB、WatchConnectivity、HealthKit、Core Location、MapKit、EventKit、AVFoundation、WidgetKit、App Intents、ActivityKit、UserNotifications |
| オンデバイスAI | SpeechAnalyzer、WhisperKit、Foundation Models、Core ML（機種・OS依存） |
| 通話 | APNs、WebRTC、CallKit/PushKit（正当VoIPのみ）、通知経由を代替 |
| Cloudflare | Workers、Hono、TypeScript、Zod、Queues、Workflows、Durable Objects、Cron、AI Gateway |
| Supabase | Auth、PostgreSQL、RLS、Storage、Realtime、pgvector（同意済み最小記憶） |
| Python | Docker/Containers、FastAPI、Pydantic、OR-Tools CP-SAT、NumPy、SciPy、scikit-learn、NeuroKit2 |
| 音声・LLM | Pipecat/LiveKit Agents、Silero VAD/Smart Turn、OpenAI Realtime、ElevenLabs、Jev等 |
| 外部AI | MCP SDK/OAuth、Dispatcher、対応API・Webhook・ローカル実行 |
| 運用 | OpenTelemetry、Langfuse、Promptfoo、Swift Testing、Vitest、pytest、GitHub Actions |

# 6\. コアエンジンの設計

## 6.1 Personal Context Engine / Condition Engine

記憶は事実・好み・仮説・一時文脈・行動履歴・生理ベースラインに分離。出所、取得時刻、有効期限、確信度、訂正・削除履歴を持つ。構造化データを基本とし、意味検索は補助に留める。会話・感情はiPhoneローカルを原則とし、目的別に必要最小限の派生情報だけクラウドへ送る。

## 文脈・コンディション推定

図3｜文脈・コンディション推定  
![][image3]  
flowchart TD  
 A\[通話・録音・入力\] \--\> D\[抽出・品質確認\]  
 B\[カレンダー・位置・実績\] \--\> D  
 C\[睡眠・HRV・主観\] \--\> D  
 D \--\> E\[端末内記憶：事実・嗜好・仮説・履歴\]  
 D \--\> F\[測定条件・時刻・個人基準比較\]  
 E \--\> G\[Context Builder：最小限文脈\]  
 F \--\> H\[特徴量・推定値・確信度\]  
 G \--\> I\[Planning / JITAI\]  
 H \--\> I  
 I \--\> J\[行動結果・本人評価\]  
 J \--\> E  
 J \--\> F  
HRVは個人内の測定条件を揃えて比較する。z=(現在値−個人平均)/個人標準偏差、または移動中央値・MAD等のロバスト統計量を候補とする。例：36ms、基準48ms、SD10msならz=-1.2、変化率-25%。これは診断・疲労判定ではない。Apple WatchのSDNNと他デバイスのRMSSDを直接混合しない。欠測・運動・体位・時間帯・測定法の違いを管理。予測はN=1の実績と主観情報で検証し、確信度低下時は推定を見送る。

## 6.2 Planning Engine

LLMはタスクの意味・工数・難易度・依存関係を推定し、構造化出力を検証する。数理ソルバーが固定予定、睡眠、余暇、移動、工数、依存関係を満たす計画を生成する。

## タスク配置と再計画

図4｜タスク配置と再計画  
![][image4]  
flowchart TD  
 A\[タスク・締切・工数\] \--\> D\[LLMによる意味理解\]  
 B\[固定予定・睡眠・余暇・移動\] \--\> E\[制約条件・目的関数\]  
 C\[コンディション・負荷推定\] \--\> E  
 D \--\> F\[OR-Tools CP-SAT\]  
 E \--\> F  
 F \--\> G{実行可能か}  
 G \--\>\|Yes\| J\[本人確認・計画反映\]  
 G \--\>\|No\| H\[不足時間・未配置の可視化\]  
 H \--\> I\[再配置・締切変更・委任・ブッチング\]  
 I \--\> J  
 J \--\> F

| 制約区分 | 条件 |
| :---- | :---- |
| ハード | 重複禁止、固定予定、本人固定枠、最低睡眠、場所機材、依存関係 |
| ソフト | 締切超過、未配置重要タスク、負荷不一致、切替、休息余暇、バッファ、変更量。厳格締切は原則守る |
| 目的関数 | min J \= w1 D \+ w2 F \+ w3 S \+ w4 R \+ w5 U（締切超過・負荷不一致・リズム乱れ・変更量・未配置重要度） |
| 受入基準 | ハード制約違反ゼロ、解なし明示、理由・不足工数、本人修正固定 |

## 6.3 JITAI Engine / CREATE・MVA

## 介入判断フロー

図5｜介入判断フロー  
![][image5]  
flowchart TD  
 A\[Decision Point\] \--\> B\[最新文脈・タスク状態・介入履歴\]  
 B \--\> C{必要性・Ability・Timing・受容性}  
 C \--\>\|不適切・不確実\| D\[見送り・再評価\]  
 C \--\>\|適切\| E\[介入選択：通知・通話・MVA・休息・再計画\]  
 E \--\> F\[反応・実行結果\]  
 D \--\> F  
 F \--\> G\[ポリシー評価・学習\]  
 G \--\> C

| JITAI要素 | 仕様 |
| :---- | :---- |
| Distal Outcome | 生活リズム・生産性・幸福度 |
| Proximal Outcomes | 着手・計画処理・睡眠確保 |
| Decision Points | 開始予定・予定終了・遅延・体調変化 |
| Tailoring Variables | 生体・生活文脈・タスク・本人反応 |
| Intervention Options | 通話・通知・ハプティクス・MVA・休息・再計画・なし |
| Decision Rules | 必要性、能力、タイミング、同意、クールダウン、鮮度、受容性、期待効果 |

例：開始時刻かつ実行可能なら通知。未着手なら短い状況確認、MVAを提示。疲労高値・データ不足なら休息提案または主観確認。会議・睡眠中や拒否直後は介入しない。締切間近でも睡眠を削らせずキャパオーバー提案を行う。初期はルールベース、将来はContextual Bandit/逐次学習を検証。相関は因果効果ではないため、N=1・マイクロランダム化試験で検証。

## 6.4 Voice Agent Engine

## 音声対話・ツール実行

図6｜音声対話・ツール実行  
![][image6]  
flowchart TD  
 A\[通話目的・最小文脈\] \--\> D\[対話ポリシー・意図分類\]  
 B\[ユーザー音声\] \--\> C\[VAD / Turn Detection / STT\]  
 C \--\> D  
 D \--\> E\[LLM / Realtime\]  
 E \--\> F\[TTS・応答\]  
 E \--\> G\[認可済みTool Gateway\]  
 G \--\> D  
 F \--\> B  
 F \--\> H\[終了条件・要約・記憶更新\]  
VAD＝発話中か、Turn Detection＝話し終えたか、Intent Classification＝何を伝えたいか。Jev等は途中STTの意図分類候補であり音声認識そのものではない。カスケード方式とSpeech-to-Speech方式を比較し、対話ポリシー・ツール認可は独立させる。発話の割込、終了条件、再試行、モデル失敗時の通知代替を実装。

| Session Type | 達成目的 |
| :---- | :---- |
| Morning Planning | 体調・今日の計画確定 |
| Task Capture | 未登録タスク・締切・工数 |
| Task Kickoff | MVA・着手 |
| Progress Check | 実績・残工数 |
| Recovery | 計画立て直し |
| Condition Check | 主観疲労・状況 |
| Capacity Alert | 負荷過多と調整提案 |
| Daily Review | 今日の結果・明日の計画 |

# 7\. FELSMATAエコシステム・MCP・ブッチング

## 外部AIと負荷調整の接続

図7｜外部AIと負荷調整の接続  
![][image7]  
flowchart TD  
 A\[FELSTUNING：タスク・文脈・計画\] \--\> B\[Agent Dispatcher / Job Manager\]  
 B \-.-\>\|対応API・Webhook\| D\[Dots / Muse / Grok bot / Local\]  
 D \<-.-\> C\[MCP Server / OAuth / Scope\]  
 C \--\> A  
 D \--\> E\[資料・要点・調査・成果物\]  
 E \--\> A  
 A \--\> F\[ブッチング：キャパオーバー予兆\]  
 F \--\> G\[本人確認・明示承認\]  
 G \--\> H\[Calendar / Slack：外部調整\]  
 H \--\> I\[再計画\]  
 I \--\> A  
MCPはデータ・ツール接続規格であり、自動実行トリガーではない。Agent Dispatcherは実行API/Webhook/スケジュール等の能力を確認し、非対応の場合はユーザー起動やMac miniローカルエージェントで代替。外部AIの各サービスの実行API・カスタムMCP可否は未確認。

| MCP Tool | 役割 |
| :---- | :---- |
| get\_upcoming\_tasks / get\_task\_details / get\_task\_schedule | タスク・期限・予定参照 |
| get\_task\_context / get\_related\_resources | 同意済み最小文脈・資料 |
| submit\_preparation / update\_agent\_job | 成果物・進捗登録 |
| propose\_subtasks / propose\_new\_task / request\_reschedule | 提案のみ、書込権限と承認分離 |

ブッチングの3段階（Yレポート §3.1.2）：①客観的なキャパオーバーの事前通知（本人、外部共有は承認）②状況が改善しない場合に辞退を提案し本人が明示的に承認③根拠に応じた辞退文生成と正式な出欠更新・Slack送信。閾値未達やデータ不足で自動生成しない場合も、本人の自由な辞退・休息を阻害しない。罪悪感や社会的責任感を利用した過度な圧力は避ける。辞退後は必要に応じ休息またはタスク処理を支援し、再計画する。

# 8\. データモデル

## 主要エンティティの関係

図8｜主要エンティティの関係  
![][image8]  
erDiagram  
 USERS \|\|--\|\| USER\_PROFILES : has  
 USERS \|\|--o{ CONSENTS : grants  
 USERS \|\|--o{ TASKS : owns  
 USERS \|\|--o{ PLANS : owns  
 USERS \|\|--o{ CALENDAR\_EVENTS : has  
 USERS \|\|--o{ HEALTH\_SAMPLES : records  
 USERS \|\|--o{ CONDITION\_ESTIMATES : has  
 USERS \|\|--o{ MEMORIES : stores  
 USERS \|\|--o{ INTERVENTIONS : receives  
 TASKS \|\|--o{ TASK\_DEPENDENCIES : depends\_on  
 TASKS \|\|--o{ TASK\_BLOCKS : scheduled\_as  
 PLANS \|\|--o{ TASK\_BLOCKS : includes  
 TASKS \|\|--o{ TASK\_EXECUTIONS : executed\_as  
 TASK\_BLOCKS \|\|--o{ INTERVENTIONS : triggers  
 INTERVENTIONS \|\|--o{ INTERVENTION\_OUTCOMES : produces  
 INTERVENTIONS \|\|--o{ VOICE\_SESSIONS : initiates  
 VOICE\_SESSIONS \|\|--o{ MEMORIES : extracts  
 VOICE\_SESSIONS \|\|--o{ TRANSCRIPTS : contains  
 TASKS \|\|--o{ AGENT\_JOBS : delegates  
 AGENT\_JOBS \|\|--o{ AGENT\_ARTIFACTS : produces  
 USERS \|\|--o{ CAPACITY\_ALERTS : receives  
 CAPACITY\_ALERTS \|\|--o{ BUTCHING\_REQUESTS : generates  
 BUTCHING\_REQUESTS \|\|--o{ APPROVALS : requires

| データ群 | テーブル候補 |
| :---- | :---- |
| 認証設定 | users / user\_profiles / consents / integration\_accounts |
| タスク | tasks / task\_dependencies / task\_blocks / task\_executions / plans / calendar\_events |
| 健康文脈 | health\_samples / health\_baselines / condition\_estimates / context\_events |
| 記憶通話 | memories / memory\_embeddings / voice\_sessions / transcripts（機微内容は端末内原則） |
| 介入 | interventions / intervention\_outcomes / intervention\_policies |
| エージェント | agent\_jobs / agent\_artifacts |
| ブッチング | capacity\_alerts / butching\_requests / approvals |
| 監査 | audit\_logs（機微情報を記録しない） |

各行は所有者、時刻、バージョン、出所、削除状態を持つ。RLSをDB・Storageに適用し、管理者権限も最小化。tasksとtask\_blocksとtask\_executionsを分離することで予定3時間／実績4時間を正確に記録できる。端末内DBとクラウド間は冪等キー、更新競合、削除伝播、オフラインキューで同期。

# 9\. Apple Ecosystem・実装上の制約

## Apple Watch録音からタスク登録

図9｜Apple Watch録音からタスク登録  
![][image9]  
sequenceDiagram  
 participant U as User  
 participant W as Apple Watch  
 participant P as iPhone  
 participant STT as SpeechAnalyzer / WhisperKit  
 participant DB as Supabase  
 U-\>\>W: 録音開始・停止  
 W-\>\>P: WatchConnectivity転送  
 P-\>\>STT: 端末内文字起こし  
 STT--\>\>P: テキスト  
 P-\>\>P: タスク候補抽出・重複確認・最小化  
 U-\>\>P: 必要に応じ確認  
 P-\>\>DB: 許可されたタスクのみ同期  
 P--\>\>W: 結果・音声削除

| 機能 | 制約・代替 |
| :---- | :---- |
| HealthKit | 任意間隔・即時性非保証、鮮度・欠測 |
| Watch録音・ジェスチャー | ユーザー起動基本、OS制約、常時実行を前提にしない |
| 音声転送・文字起こし | Watch録音転送、iPhone重処理、遅延・電池・再試行 |
| SNS遮断 | FamilyControls/ManagedSettings/DeviceActivity、権限・Entitlement・本人解除 |
| 着信UX | CallKit/PushKitは実VoIP、通常通知からの開始を代替 |
| 集中モード・位置 | 公開APIと許可に限定 |
| 録音・組織 | 同意、機密規則、ローカル処理と破棄 |

# 10\. OSS調査・技術選定

以下は前チャットで挙げた候補の統合カタログ。ライセンス、保守状況、iOS/watchOS互換性、商用条件、実機性能は採用前に再確認する。OSSでない商用APIを明確に区別する。

| OSS／リンク | 用途・方針 |
| :---- | :---- |
| Open Wearables [https\://github.com/the-momentum/open-wearables](https://github.com/the-momentum/open-wearables) | マルチウェアラブル統合・正規化・同期。運用負荷確認 |
| OR-Tools [https\://github.com/google/or-tools](https://github.com/google/or-tools) | CP-SAT、採用推奨 |
| Pipecat [https\://github.com/pipecat-ai/pipecat](https://github.com/pipecat-ai/pipecat) | 音声パイプライン、モデル切替 |
| LiveKit Agents [https\://github.com/livekit/agents](https://github.com/livekit/agents) | WebRTC、音声エージェント |
| WhisperKit [https\://github.com/argmaxinc/argmax-oss-swift](https://github.com/argmaxinc/argmax-oss-swift) | 端末内ASR、SpeechAnalyzer比較 |
| NeuroKit2 [https\://github.com/neuropsychology/NeuroKit](https://github.com/neuropsychology/NeuroKit) | ECG・PPG・HRV解析（適切な入力） |
| Fluxure [https\://github.com/FluxureCalendar/Fluxure](https://github.com/FluxureCalendar/Fluxure) | 自動配置・分割の参考 |
| Nexus Task Scheduler [https\://github.com/parkerdavis-cell/nexus-task-scheduler](https://github.com/parkerdavis-cell/nexus-task-scheduler) | 自動スケジューリング参考 |
| Tasker [https\://github.com/Dalvelac/Tasker](https://github.com/Dalvelac/Tasker) | UI・データ設計参考 |
| whisper.cpp [https\://github.com/ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp) | ローカルASR比較 |
| Silero VAD [https\://github.com/snakers4/silero-vad](https://github.com/snakers4/silero-vad) | 発話区間検出 |
| Smart Turn [https\://github.com/pipecat-ai/smart-turn](https://github.com/pipecat-ai/smart-turn) | 発話終了推定 |
| Mem0 [https\://github.com/mem0ai/mem0](https://github.com/mem0ai/mem0) | 記憶抽出参考 |
| Graphiti [https\://github.com/getzep/graphiti](https://github.com/getzep/graphiti) | 時間軸付き知識グラフ |
| pgvector [https\://github.com/pgvector/pgvector](https://github.com/pgvector/pgvector) | 同意済みベクトル検索 |

| 基盤OSS | 用途 |
| :---- | :---- |
| GRDB.swift [https\://github.com/groue/GRDB.swift](https://github.com/groue/GRDB.swift) | SQLite |
| TCA [https\://github.com/pointfreeco/swift-composable-architecture](https://github.com/pointfreeco/swift-composable-architecture) | 状態管理・テスト |
| supabase-swift [https\://github.com/supabase/supabase-swift](https://github.com/supabase/supabase-swift) | Swift SDK |
| Swift Collections [https\://github.com/apple/swift-collections](https://github.com/apple/swift-collections) | データ構造 |
| MLX Swift LM [https\://github.com/ml-explore/mlx-swift-lm](https://github.com/ml-explore/mlx-swift-lm) | ローカルLLM |
| Hono [https\://github.com/honojs/hono](https://github.com/honojs/hono) | Workers API |
| Zod [https\://github.com/colinhacks/zod](https://github.com/colinhacks/zod) | 型検証 |
| FastAPI [https\://github.com/fastapi/fastapi](https://github.com/fastapi/fastapi) | Python API |
| Pydantic [https\://github.com/pydantic/pydantic](https://github.com/pydantic/pydantic) | スキーマ |
| scikit-learn [https\://github.com/scikit-learn/scikit-learn](https://github.com/scikit-learn/scikit-learn) | 統計・ML |
| River [https\://github.com/online-ml/river](https://github.com/online-ml/river) | 逐次学習 |
| MCP SDK [https\://github.com/modelcontextprotocol/typescript-sdk](https://github.com/modelcontextprotocol/typescript-sdk) | 外部AIツール接続 |
| Langfuse [https\://github.com/langfuse/langfuse](https://github.com/langfuse/langfuse) | 観測評価、ライセンス・データ送信確認 |
| Promptfoo [https\://github.com/promptfoo/promptfoo](https://github.com/promptfoo/promptfoo) | プロンプト評価 |
| OpenTelemetry [https\://github.com/open-telemetry](https://github.com/open-telemetry) | トレース |
| OpenFeature [https\://github.com/open-feature](https://github.com/open-feature) | 機能フラグ |
| LiteLLM [https\://github.com/BerriAI/litellm](https://github.com/BerriAI/litellm) | 統一LLM IF |

優先技術検証：①OR-Tools（計画制約）②Pipecat/LiveKit（通話品質）③Open Wearables（データ取得）④SpeechAnalyzer/WhisperKit（録音）⑤pgvector・端末内検索（文脈）⑥Jev（意図分類、日本語・遅延・価格）⑦NeuroKit2（適切な生体データがある場合）。OpenAI Realtime、ElevenLabs、JevモデルAPI等はOSSとは別の商用サービス候補。

# 11\. 非機能要件・検証指標

| 技術指標（暫定） | 評価 |
| :---- | :---- |
| 通常API | p95 500ms以内 |
| 週間再配置 | 3秒以内目標（規模固定） |
| 通話遅延 | 発話終了から応答1秒以内目標 |
| 録音→候補 | 短い録音終了後10秒以内 |
| 抽出精度 | Precision 95%以上目標、Recall・誤登録も評価 |
| 制約・承認 | ハード制約違反・無承認外部送信・重複発動ゼロ |
| 同期障害 | 冪等性、再試行、オフライン、監査復旧 |
| 電池費用 | Watch電力・LLM音声コスト実測 |
| プライバシー | 同意、RLS、暗号化、削除、監査、録音抑止 |

| 成果指標 | 評価 |
| :---- | :---- |
| Yレポート睡眠 | 起床就寝ほぼ一定、6時間以上（最低ライン例、個別必要量尊重） |
| Yレポート計画 | 締切前日にほぼ処理済み、未着手なし |
| YレポートSNS | 深夜連続視聴1時間未満（測定可否検証） |
| 着手進捗 | 開始遅延、締切直前割合、重要タスク完了 |
| 生活健康 | 徹夜、就寝起床ばらつき、社会的時差、余暇、満足度 |
| 通話 | 応答拒否率、介入負担・成功、本人評価 |
| AI準備 | 準備時間削減、成果物品質、本人の思考 |
| ブッチング | 辞退後の負荷・集中・休息・心理・組織受容性 |

計画完了率が上がって睡眠が悪化する場合は成功と見なさない。N=1ではベースラインと導入後の時系列を観測し、本人の同意のもと介入の有無や内容を比較する。介入効果・因果性・健康寿命延伸は未実証。

# 12\. PHFからPMFへの展開・ロードマップ

| 段階 | 開発検証 |
| :---- | :---- |
| 1 タスク基盤 | Task model、カレンダー、Supabase、実績、SwiftUI |
| 2 最適配置 | OR-Tools、睡眠余暇締切保護、工数分解、再計画、容量不足 |
| 3 文脈体調 | HealthKit、端末内記憶、欠測、個人基準 |
| 4 通話JITAI | 目的別通話、介入ゲート、MVA、SNS遮断 |
| 5 Watch | 録音転送文字起こし抽出、充電・電力 |
| 6 エコシステム | MCP、Dispatcher、ブッチング承認外部調整 |
| 7 高度化 | 逐次学習、他社Wearable、企業導入、報酬検証 |

ETSUZAN期間中はPHF（Product Hashizaki Fit）に集中し、完成形の機能全てを同時実装しない。順序は依存関係の提案であり、実機制約が強いWatch録音・SNS遮断・着信・MCPについては並行して早期PoCを行う。

| N=1と市場差分 | 拡張設計 |
| :---- | :---- |
| 生活構造裁量 | 固定勤務・家事育児・顧客対応、就業内順序・退勤後回復 |
| 不調原因 | 多様な個別性、医学判断なし |
| 組織心理 | 不安・組織合意・評価利用禁止、チーム負荷調整 |
| 動機支払い手 | B2C/B2B/B2B2C、健康経営・保険者、報酬原資・過労防止・支払意思 |
| デバイス・セキュリティ | 充電習慣・職場録音規則・ローカル抽出・録音オフ |

# 13\. 残課題・意思決定ログ

| 課題 | 対応方針 |
| :---- | :---- |
| 測定精度 | 睡眠HRV差・個人基準・欠測・主観・デバイス差 |
| 充電装着 | 入浴充電・低残量通知・シャワー派残課題 |
| 通話負担 | 頻度制御・非応答学習・録音補完・有益会話 |
| インセンティブ | Evaluate、短期利益、過労防止、報酬原資倫理 |
| ブッチング | 根拠・本人承認・組織心理・休息の尊重 |
| 受診遅れ | 診断せず、異常傾向・症状時に医療相談 |
| 外部API・OS | MCP起動非保証、CallKit/PushKit/FamilyControls/ジェスチャー実機確認 |
| データ設計 | 端末内優先とサーバー責務・同期範囲・保管期間・第三者共有確定 |
| 既存コード | リポジトリ未監査、移行工数・依存未確定 |

自社の競争優位性はContext・Condition・Planningの目的関数・JITAI・個人学習・対話目的・外部負荷調整とUX。既存OSSはウェアラブル連携、ソルバー、ASR/TTS、WebRTC、DB、ベクトル検索、MCP通信、監視に活用する。

# 14\. 参照資料・設計の位置づけ

一次資料：Yレポート第1報『FELSMATA 構想の整理』2026年11月29日、§1.1–1.4（事業方針）、§2.1–2.3（顧客課題・介入点）、§3.1–3.4（仕様・競合・残課題）、§4.1–4.3（対応策・市場差分・展望）、§5（結論）。  
FigJam：ETSUZAN\_アプリ要件定義（緑付箋48枚中46枚、対象外2枚除外） https\://www\.figma.com/board/PDWOkSxcPhE4GvkbtR3YR6/ETSUZAN\_%E3%82%A2%E3%83%97%E3%83%AA%E8%A6%81%E4%BB%B6%E5%AE%9A%E7%BE%A9?node-id=2364-1413  
Hara et al. (2025) https\://doi.org/10.1097/JOM.0000000000003431 ／ METI健康課題推計 https\://www\.meti.go.jp/policy/mono\_info\_service/healthcare/downloadfiles/jyosei\_keizaisonshitsu.pdf ／ Van Dongen et al. (2003) https\://doi.org/10.1093/sleep/26.2.117 ／ Seol et al. (2025) https\://doi.org/10.1038/s41746-025-02155-3 ／ Shaffer & Ginsberg (2017) https\://doi.org/10.3389/fpubh.2017.00258 ／ O’Grady et al. (2024) https\://doi.org/10.3390/s24196220  
行動変容：Stephen Wendel『行動を変えるデザイン』2020（原レポート\[16\]）；Nahum-Shani et al. JITAI設計原則 https\://pmc.ncbi.nlm.nih.gov/articles/PMC5364076/ ；JITAIレビュー https\://pmc.ncbi.nlm.nih.gov/articles/PMC11583291/ ；pJITAI Toolbox https\://d3c.isr.umich.edu/d3c\_project/no-code-platform-for-creating-personalized-adaptive-mhealth-interventions-using-reinforcement-learning/  
技術参考： https\://developers.cloudflare.com/workers/ ／ https\://developers.cloudflare.com/workflows/ ／ https\://developers.cloudflare.com/queues/ ／ https\://developer.apple.com/documentation/healthkit ／ https\://developer.apple.com/documentation/watchconnectivity ／ https\://developer.apple.com/documentation/pushkit ／ https\://developer.apple.com/documentation/familycontrols ／ https\://supabase.com/docs ／ https\://modelcontextprotocol.io/ 。OSSの各URLは第10章。前チャット調査の候補を引き継いだものであり、今回の文書作成において全OSSの最新バージョン・ライセンスを再調査していない。  
文書の範囲：前チャットの286機能＋Yレポートに基づく追加15項目、図のMermaidソース、ネイティブ表、技術設計、検証計画。完成形は設計案、PHFの実証・既存実装との照合・法令/規約/ライセンス/性能検証を経て更新する。  


[image1]: (embedded-image-omitted)

[image2]: (embedded-image-omitted)

[image3]: (embedded-image-omitted)

[image4]: (embedded-image-omitted)

[image5]: (embedded-image-omitted)

[image6]: (embedded-image-omitted)
