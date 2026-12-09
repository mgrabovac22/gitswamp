import { describe, expect, it } from "vitest";
import {
  limbTracks,
  PET_LIMB_ANCHORS,
  PET_WALK_SPEED,
  floorStridesFor,
  restingLimb,
  type Limb,
} from "@/features/shell/petLimbMotion";
import { outingTricks } from "@/features/shell/petTricks";

const LIMBS: Limb[] = ["leg-near", "leg-far", "arm-near", "arm-far"];

describe("petLimbMotion constants", () => {
  it("exposes anchors for every limb", () => {
    for (const limb of LIMBS) {
      expect(PET_LIMB_ANCHORS[limb]).toEqual(expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }));
    }
    expect(PET_WALK_SPEED).toBeGreaterThan(0);
  });
});

describe("floorStridesFor", () => {
  it("clamps the stride count between 1 and 12", () => {
    expect(floorStridesFor(0, 100)).toBe(1);
    expect(floorStridesFor(1_000_000, 100)).toBe(12);
  });

  it("scales with the distance and inverse sprite width", () => {
    expect(floorStridesFor(500, 100)).toBe(floorStridesFor(1000, 200));
    expect(floorStridesFor(1000, 100)).toBeGreaterThanOrEqual(floorStridesFor(500, 100));
  });

  it("returns whole numbers", () => {
    for (const distance of [12, 340, 777, 1234]) {
      expect(Number.isInteger(floorStridesFor(distance, 90))).toBe(true);
    }
  });
});

describe("restingLimb", () => {
  it("produces static shapes with distinct legs and arms", () => {
    const leg = restingLimb("leg-near");
    const arm = restingLimb("arm-far");
    expect(leg.skin).toContain("M");
    expect(leg.claws).not.toBe("");
    expect(arm.claws).toBe("");
    expect(leg.detail).toContain("Q");
    expect(arm.shine).toContain("Q");
  });
});

describe("limbTracks", () => {
  it("builds a looping walk track when idle", () => {
    const [track] = limbTracks("leg-near", false, []);
    expect(track.repeat).toBe("indefinite");
    expect(track.dur).toBe("0.66s");
    expect(track.times!.split(";").length).toBeGreaterThan(10);
    expect(track.values.skin.split(";").length).toBe(track.times!.split(";").length);
  });

  it("walks on an outing even with a schedule", () => {
    const tracks = limbTracks("arm-near", true, outingTricks(1));
    expect(tracks[0].repeat).toBe("indefinite");
    expect(tracks.length).toBeGreaterThan(1);
  });

  it("adds transitions for each scheduled trick", () => {
    const schedule = outingTricks(1);
    const tracks = limbTracks("leg-far", false, schedule);
    expect(tracks).toHaveLength(schedule.length);
    for (const track of tracks) {
      expect(track.repeat).toBe(1);
      expect(track.values.skin.split(";").length).toBe(track.times!.split(";").length);
    }
  });

  it("adds a wall course and landing for a grand finale", () => {
    const tracks = limbTracks("leg-near", true, outingTricks(2));
    const names = tracks.map(track => track.begin);
    expect(names).toContain("3.2s");
    expect(names).toContain("18.2s");
  });

  it("adds a turn segment for ordinary outings", () => {
    const tracks = limbTracks("leg-near", true, outingTricks(1));
    expect(tracks.some(track => track.begin === "9.8s")).toBe(true);
  });

  it("repeats the walk segment for floor strides", () => {
    const [walk, ...rest] = limbTracks("leg-near", false, outingTricks(1), 3);
    expect(walk.repeat).toBe(3);
    expect(walk.begin).toBe("0s;5.45s;10.9s;16.35s");
    expect(walk.dur.startsWith("1.216")).toBe(true);
    expect(rest.length).toBe(outingTricks(1).length);
  });

  it("caches identical tracks", () => {
    const first = limbTracks("arm-far", false, []);
    const second = limbTracks("arm-far", false, []);
    expect(second[0]).toBe(first[0]);
  });
});

