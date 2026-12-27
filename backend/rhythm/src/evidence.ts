import type { EvidenceKey } from "./types.js";

// 提案の根拠となる文献。
export const EVIDENCE: Record<EvidenceKey, { citation: string; url: string; claim: string }> = {
  plews2013: {
    citation: "Plews et al. 2013",
    url: "https://pubmed.ncbi.nlm.nih.gov/23852425/",
    claim: "持久系選手のHRVの解釈では平均化や個人差に注意が必要。単日の値で作業量を決める根拠にはしない。",
  },
  saw2016: {
    citation: "Saw et al. 2016",
    url: "https://pubmed.ncbi.nlm.nih.gov/26423706/",
    claim: "競技者の練習負荷の変化を本人の申告が捉えた研究のレビュー。日常の作業量への換算は未検証。",
  },
  banks2010: {
    citation: "Banks et al. 2010",
    url: "https://pubmed.ncbi.nlm.nih.gov/20815182/",
    claim: "実験で睡眠を5夜続けて制限した後、1夜の回復睡眠では注意課題の成績が戻りきらなかった。",
  },
  lowe2017: {
    citation: "Lowe et al. 2017",
    url: "https://pubmed.ncbi.nlm.nih.gov/28757454/",
    claim: "睡眠制限の実験をまとめた分析で、持続注意や実行機能など課題ごとに成績の変化量が異なった。",
  },
  limDinges2010: {
    citation: "Lim & Dinges 2010",
    url: "https://pubmed.ncbi.nlm.nih.gov/20438143/",
    claim: "短期の断眠実験をまとめた分析で、単純な注意課題の見落としは増え、推論の正確さには有意差がなかった。部分的な睡眠不足を作業量に換算する倍率は製品の初期値。",
  },
  vanDongen2004: {
    citation: "Van Dongen et al. 2004",
    url: "https://pubmed.ncbi.nlm.nih.gov/15164894/",
    claim: "同じ参加者で断眠実験を繰り返すと、成績の変化に一貫した個人差がみられた。",
  },
  buchheit2014: {
    citation: "Buchheit 2014",
    url: "https://pubmed.ncbi.nlm.nih.gov/24578692/",
    claim: "心拍指標は測定誤差や個人内の変化幅を考慮し、本人の申告などと合わせて解釈する。",
  },
  altini2021: {
    citation: "Altini & Plews 2021",
    url: "https://pubmed.ncbi.nlm.nih.gov/34883936/",
    claim: "日常のさまざまな状況で安静時心拍とHRVに変化がみられた。数値から原因は特定できない。",
  },
  cohen2010: {
    citation: "Cohen et al. 2010",
    url: "https://pubmed.ncbi.nlm.nih.gov/20371466/",
    claim: "長時間の覚醒を繰り返す実験で、睡眠不足が続くと夜間の課題成績の低下が大きかった。",
  },
  hilditchMcHill2019: {
    citation: "Hilditch & McHill 2019",
    url: "https://pubmed.ncbi.nlm.nih.gov/31692489/",
    claim: "起床直後の認知課題の成績低下は、前の睡眠不足や起床時刻によって大きくなることがあるとした総説。作業量を抑える時間帯と倍率は製品の初期値。",
  },
  monk2005: {
    citation: "Monk 2005",
    url: "https://pubmed.ncbi.nlm.nih.gov/15892914/",
    claim: "昼食をとらなくても午後に課題の成績が下がることがあるとした総説。人や指標によって異なり、作業量を抑える時間帯と倍率は製品の初期値。",
  },
  albulescu2022: {
    citation: "Albulescu et al. 2022",
    url: "https://pubmed.ncbi.nlm.nih.gov/36044424/",
    claim: "小休憩の研究をまとめた分析で、活力と疲労には小さな改善がみられたが、作業成績全体には有意差がなかった。負荷の高い作業後の休憩を10分とするのは製品の初期値。",
  },
  watson2015: {
    citation: "Watson et al. 2015（AASM・SRS 合同声明）",
    url: "https://pubmed.ncbi.nlm.nih.gov/26039963/",
    claim: "成人の睡眠時間の一般的な目安は、定期的に1晩7時間以上。",
  },
  hirshkowitz2015: {
    citation: "Hirshkowitz et al. 2015",
    url: "https://pubmed.ncbi.nlm.nih.gov/29073412/",
    claim: "専門家委員会が示した睡眠時間の目安は若年成人と成人で7〜9時間、高齢者で7〜8時間。必要量には個人差があり、記録が少ないときの7.5時間は製品の初期値。",
  },
  vanDongen2003: {
    citation: "Van Dongen et al. 2003",
    url: "https://pubmed.ncbi.nlm.nih.gov/12683469/",
    claim: "6時間以下の睡眠が続くと注意力が累積的に落ち、本人は気づきにくい。",
  },
  belenky2003: {
    citation: "Belenky et al. 2003",
    url: "https://pubmed.ncbi.nlm.nih.gov/12603781/",
    claim: "睡眠不足の後、数日しっかり寝ても成績は戻りきらなかった。",
  },
  phillips2017: {
    citation: "Phillips et al. 2017",
    url: "https://doi.org/10.1038/s41598-017-03171-4",
    claim: "睡眠が不規則な学生ほど成績が低く、体のリズムが遅れていた。",
  },
  windred2024: {
    citation: "Windred et al. 2024",
    url: "https://www.ncbi.nlm.nih.gov/pmc/articles/PMC10782489/",
    claim: "睡眠の規則性は、睡眠時間より長期の健康とよく関係していた（観察研究）。",
  },
  brooksLack2006: {
    citation: "Brooks & Lack 2006",
    url: "https://pubmed.ncbi.nlm.nih.gov/16796222/",
    claim: "寝不足の翌日は10分ほどの昼寝がすぐに効き、30分では起きた直後にぼんやりした。",
  },
  drake2013: {
    citation: "Drake et al. 2013",
    url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC3805807/",
    claim: "就寝6時間前のカフェインでも睡眠が1時間以上減り、本人は気づかなかった。",
  },
  chang2015: {
    citation: "Chang et al. 2015",
    url: "https://pubmed.ncbi.nlm.nih.gov/25535358/",
    claim: "寝る前に発光する画面を見ると、寝つきと翌朝の目覚めが悪くなった。",
  },
  haghayegh2019: {
    citation: "Haghayegh et al. 2019",
    url: "https://pubmed.ncbi.nlm.nih.gov/31102877/",
    claim: "就寝前の温浴と入眠までの時間の関連をまとめたレビュー。最適な時刻や効果には個人差がある。",
  },
  stutz2019: {
    citation: "Stutz et al. 2019",
    url: "https://pubmed.ncbi.nlm.nih.gov/30374942/",
    claim: "夜の運動が一律に睡眠を悪化させるとはいえない。強度と就寝までの時間を考慮する。",
  },
  craven2022: {
    citation: "Craven et al. 2022",
    url: "https://pubmed.ncbi.nlm.nih.gov/35708888/",
    claim: "急性の睡眠不足と運動成績の低下の関連を示したレビュー。個人の運動可否を診断するものではない。",
  },
  youngstedt2019: {
    citation: "Youngstedt et al. 2019",
    url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC6462487",
    claim: "1時間の中強度運動で実施時刻と概日位相の変化を調べた研究。短い散歩や夜の運動全般へ一律に当てはめない。",
  },
  wehrens2017: {
    citation: "Wehrens et al. 2017",
    url: "https://doi.org/10.1016/j.cub.2017.04.059",
    claim: "食事の時刻は代謝のリズムを動かす。",
  },
  gu2020: {
    citation: "Gu et al. 2020（20人の無作為化クロスオーバー試験）",
    url: "https://pubmed.ncbi.nlm.nih.gov/32525525/",
    claim: "18時と22時の夕食で夜間の代謝を比較。就寝3時間前という初期案や個人の睡眠改善を検証した研究ではない。",
  },
  duan2021: {
    citation: "Duan et al. 2021（上記試験の睡眠解析）",
    url: "https://pubmed.ncbi.nlm.nih.gov/34017207/",
    claim: "就寝5時間前と1時間前の夕食で通常の睡眠段階に有意な悪化はなかった。早い夕食による睡眠改善を保証しない。",
  },
  smarrSchirmer2018: {
    citation: "Smarr & Schirmer 2018",
    url: "https://www.nature.com/articles/s41598-018-23044-8",
    claim: "平日と休日の生活時刻のずれが大きい学生ほど成績が低かった（観察研究）。",
  },
};
