import { beforeEach, describe, expect, it, vi } from "vitest";

const ENABLED_KEY = "gitswamp-desktop-pet";
const APPEARANCE_KEY = "gitswamp-desktop-pet-appearance";

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

async function load() {
  return import("@/features/shell/petPreferences");
}

describe("petPreferences", () => {
  it("exposes the available pet options", async () => {
    const pet = await load();
    expect(pet.PET_HATS.map(item => item.id)).toEqual(["none", "top", "crown", "beanie", "party", "explorer"]);
    expect(pet.PET_ACCESSORIES.map(item => item.id)).toEqual(["none", "bandana", "bow"]);
    expect(pet.PET_COLORS.map(item => item.id)).toEqual(["plum", "river", "copper", "rose", "ink"]);
    expect(pet.PET_COLORS.every(item => item.value.startsWith("#"))).toBe(true);
    expect(pet.DEFAULT_PET).toEqual({
      name: "Swampy",
      hat: "none",
      accessory: "none",
      color: "plum",
      tricks: true,
    });
  });

  it("defaults to disabled with the default appearance", async () => {
    const pet = await load();
    expect(pet.petEnabled.value).toBe(false);
    expect(pet.petAppearance.value).toEqual(pet.DEFAULT_PET);
  });

  it("reads the stored enabled flag and appearance", async () => {
    localStorage.setItem(ENABLED_KEY, "true");
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify({
      name: "  Croc  ",
      hat: "crown",
      accessory: "bow",
      color: "river",
      tricks: false,
    }));
    const pet = await load();
    expect(pet.petEnabled.value).toBe(true);
    expect(pet.petAppearance.value).toEqual({
      name: "Croc",
      hat: "crown",
      accessory: "bow",
      color: "river",
      tricks: false,
    });
  });

  it("falls back to defaults for malformed appearance JSON", async () => {
    localStorage.setItem(APPEARANCE_KEY, "{not json");
    const pet = await load();
    expect(pet.petAppearance.value).toEqual(pet.DEFAULT_PET);
  });

  it("sanitizes unknown values and truncates long names", async () => {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify({
      name: "x".repeat(40),
      hat: "nope",
      accessory: "nope",
      color: "nope",
      tricks: "yes",
    }));
    const pet = await load();
    expect(pet.petAppearance.value.name).toHaveLength(24);
    expect(pet.petAppearance.value.hat).toBe("none");
    expect(pet.petAppearance.value.accessory).toBe("none");
    expect(pet.petAppearance.value.color).toBe("plum");
    expect(pet.petAppearance.value.tricks).toBe(true);
  });

  it("persists enabled state", async () => {
    const pet = await load();
    pet.setPetEnabled(true);
    expect(pet.petEnabled.value).toBe(true);
    expect(localStorage.getItem(ENABLED_KEY)).toBe("true");
    pet.setPetEnabled(false);
    expect(pet.petEnabled.value).toBe(false);
    expect(localStorage.getItem(ENABLED_KEY)).toBe("false");
  });

  it("saves and sanitizes the appearance", async () => {
    const pet = await load();
    pet.savePetAppearance({
      name: "  Mallow  ",
      hat: "party",
      accessory: "bandana",
      color: "copper",
      tricks: false,
    });
    expect(pet.petAppearance.value).toEqual({
      name: "Mallow",
      hat: "party",
      accessory: "bandana",
      color: "copper",
      tricks: false,
    });
    expect(JSON.parse(localStorage.getItem(APPEARANCE_KEY) ?? "null")).toEqual(pet.petAppearance.value);

    pet.savePetAppearance({
      name: "",
      hat: "nope" as never,
      accessory: "nope" as never,
      color: "nope" as never,
      tricks: "nope" as never,
    });
    expect(pet.petAppearance.value).toEqual(pet.DEFAULT_PET);
  });
});
