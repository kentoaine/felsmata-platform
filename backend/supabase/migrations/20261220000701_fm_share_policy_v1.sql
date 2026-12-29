begin;

-- 余裕の共有の同意文 v1 を承認済みの版として登録する。依頼者が同意文を承認してから当てる。
-- 版の名前は Web の currentPolicyVersion（apps/butchingu/web/src/sharePolicy.ts）と同じ。
-- 同意文が見せると約束するのは総合の段階と更新時刻だけなので、許す範囲は 'overall' だけにする。
-- approved_at はトリガーが承認した時刻に固定する（20261210001300）。
insert into fm_private.share_policy_versions (version, approved_at, scopes)
  values ('2026-12-11-v1-provisional', now(), array['overall']);

commit;
