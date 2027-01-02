import { afterEach, describe, expect, it, vi } from "vitest";

const { requireSession } = vi.hoisted(() => ({ requireSession: vi.fn() }));
vi.mock("../supabase/functions/_shared/supabase.ts", () => ({ requireSession }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("dashboard league weeks", () => {
  it.each([
    { concurrentSave: false, largeSeason: false },
    { concurrentSave: true, largeSeason: false },
    { concurrentSave: false, largeSeason: true }
  ])("loads complete pick counts and preserves concurrent saves: %j", async ({ concurrentSave, largeSeason }) => {
    vi.spyOn(Math, "random").mockReturnValue(0.9);
    const player = { id: "player", league_id: "league", display_name: "Player", active: true };
    const currentWeekId = largeSeason ? "week-17" : "week-14";
    let games = [4, 5, 14].map((number) => ({
      id: `game-${number}`, season_id: "season", week_id: `week-${number}`, status: "FINAL",
      kickoff_at: "2026-01-01T00:00:00Z", home_team_id: "home", away_team_id: "away",
      winner_team_id: number === 5 ? "away" : "home", is_tie: false,
      week: { id: `week-${number}`, week_code: `WEEK_${number}`, display_name: `Week ${number}`, sequence_number: number },
      home_team: { id: "home", abbreviation: "H" }, away_team: { id: "away", abbreviation: "A" }
    }));
    const players = largeSeason ? Array.from({ length: 4 }, (_, index) => ({ ...player, id: index ? `player-${index}` : player.id })) : [player];
    if (largeSeason) {
      games = Array.from({ length: 17 }, (_, index) => index + 1).flatMap((number) =>
        Array.from({ length: 16 }, (_, index) => ({
          ...games[0], id: `game-${number}-${index}`, week_id: `week-${number}`,
          winner_team_id: number === 5 ? "away" : "home",
          week: { id: `week-${number}`, week_code: `WEEK_${number}`, display_name: `Week ${number}`, sequence_number: number }
        }))
      );
    }
    const picks = games.flatMap((game) => players.map((participant) => ({ player_id: participant.id, game_id: game.id, team_id: "home", source: "PLAYER" })));
    const concurrentPick = concurrentSave ? picks.pop()! : null;
    const tables: Record<string, any[]> = {
      seasons: [{ id: "season", year: 2026, name: "Season", league_id: "league", status: "ACTIVE", current_week_id: currentWeekId }],
      weeks: games.map((game) => ({ ...game.week, status: "FINAL" })),
      players, games, picks
    };
    const supabase = {
      from(table: string) {
        let rows = [...tables[table]];
        let single = false;
        let columns = "";
        let start = 0;
        let end = 999;
        let writeError: { code: string; message: string } | null = null;
        const value = (row: any, column: string) => column.split(".").reduce((entry, key) => entry?.[key], row);
        const query = {
          select(selectedColumns: string) { columns = selectedColumns; return query; },
          eq(column: string, expected: unknown) { rows = rows.filter((row) => value(row, column) === expected); return query; },
          neq(column: string, excluded: unknown) { rows = rows.filter((row) => value(row, column) !== excluded); return query; },
          in(column: string, values: unknown[]) { rows = rows.filter((row) => values.includes(value(row, column))); return query; },
          lte() { return query; },
          order() { return query; },
          range(from: number, to: number) { start = from; end = to; return query; },
          single() { single = true; return query; },
          insert(newRows: any[]) {
            for (const row of newRows) {
              if (picks.some((pick) => pick.player_id === row.player_id && pick.game_id === row.game_id)) {
                writeError = { code: "23505", message: 'duplicate key value violates unique constraint "picks_player_id_game_id_key"' };
              } else picks.push(row);
            }
            return query;
          },
          upsert(newRows: any[], options: { onConflict: string; ignoreDuplicates?: boolean }) {
            expect(options.onConflict).toBe("player_id,game_id");
            for (const row of newRows) {
              const existing = picks.find((pick) => pick.player_id === row.player_id && pick.game_id === row.game_id);
              if (!existing) picks.push(row);
              else if (!options.ignoreDuplicates) Object.assign(existing, row);
            }
            return query;
          },
          then(resolve: (result: { data: any; error: typeof writeError }) => unknown) {
            // A second request commits after the last page of the initial lookup.
            if (table === "picks" && columns === "player_id, game_id" && start >= rows.length && concurrentPick && !picks.includes(concurrentPick)) picks.push(concurrentPick);
            return Promise.resolve(resolve({ data: single ? rows[0] : table === "picks" ? rows.slice(start, end + 1) : rows, error: writeError }));
          }
        };
        return query;
      }
    };
    requireSession.mockResolvedValue({ supabase, player });
    let handler!: (request: Request) => Promise<Response>;
    vi.stubGlobal("Deno", { serve: (callback: typeof handler) => { handler = callback; } });
    const endpoint = "../supabase/functions/get-dashboard/index.ts";
    await import(endpoint);

    const response = await handler(new Request("https://example.com", { method: "POST" }));
    expect(response.status).toBe(200);
    const dashboard = await response.json();
    if (largeSeason) {
      expect(dashboard.weeklyResults).toHaveLength(16);
      expect(dashboard.standings[0].record).toMatchObject({ wins: 240, losses: 16, correct: 240, wrong: 16 });
      expect(dashboard.currentWeek).toMatchObject({ submittedPicks: 64, expectedPicks: 64, complete: true });
      expect(picks).toHaveLength(1088);
      expect(picks.every((pick) => pick.source === "PLAYER")).toBe(true);
    } else {
      expect(dashboard.weeklyResults.map((week: any) => week.displayName)).toEqual(["Week 5", "Week 14"]);
      expect(dashboard.standings[0].record).toMatchObject({ wins: 1, losses: 1, correct: 1, wrong: 1 });
    }
    expect(dashboard.currentWeek.pickProgress[0]).toMatchObject({ submittedPicks: largeSeason ? 16 : 1, expectedPicks: largeSeason ? 16 : 1 });
    if (!largeSeason) {
      expect(picks.filter((pick) => pick.game_id === "game-14")).toEqual([
        { player_id: player.id, game_id: "game-14", team_id: "home", source: "PLAYER" }
      ]);
    }
  });
});
