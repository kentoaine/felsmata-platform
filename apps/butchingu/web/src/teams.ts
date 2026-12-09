export interface Team {
  id: string;
  name: string;
  memberCount?: number;
}

export type ListTeams = () => Promise<readonly Team[]>;

// チーム一覧 API の提供後、認証済みの利用者の所属をここで取得する。
export const listTeams: ListTeams = () => Promise.resolve([]);
