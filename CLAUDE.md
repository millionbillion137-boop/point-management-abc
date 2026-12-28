# 作業の決まり

- プレビューは、いつも https://preview.point-management-abc.pages.dev を案内する。ブランチごとのURL（claude-…）は案内しない。
- このURLには「main ＋ 開いているPRすべて」が自動で入る（`.github/workflows/preview.yml`）。`preview` ブランチには直接 push しない。
- 変更を push したら、上のURLに反映されたことを確かめてから知らせる。
- `preview` のチェックが失敗したら、PRどうしがぶつかっている。先に開いているPRのブランチを自分のブランチに取り込んで直す。
- 本番 https://point-management-abc.pages.dev には、main にマージすると反映される。
