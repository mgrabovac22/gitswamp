import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type PerspectiveCamera, type Scene, Vector3 } from "three";
import { buildRepositoryCityScene } from "@/features/repository/city/repositoryCityScene";
import { RepositoryCityThreeRenderer } from "@/features/repository/city/repositoryCityThree";
import type { CityRadarMarker, RepositoryCityFile } from "@/features/repository/city/repositoryCity.types";

const gpu = vi.hoisted(() => ({
  render: vi.fn<(scene: Scene, camera: PerspectiveCamera) => void>(),
  dispose: vi.fn(),
  contextLoss: vi.fn(),
  size: vi.fn(),
  pixelRatio: vi.fn(),
}));

vi.mock("three", async (importActual) => {
  const three = await importActual<typeof import("three")>();
  return {
    ...three,
    WebGLRenderer: class {
      readonly domElement: HTMLCanvasElement;
      renderLists = { dispose: vi.fn() };
      constructor({ canvas }: { canvas: HTMLCanvasElement }) {
        this.domElement = canvas;
      }
      setPixelRatio(value: number) {
        gpu.pixelRatio(value);
      }
      getPixelRatio() {
        return 1;
      }
      setClearColor() {}
      setAnimationLoop() {}
      setSize = gpu.size;
      render(scene: Scene, camera: PerspectiveCamera) {
        scene.updateMatrixWorld();
        camera.updateMatrixWorld();
        gpu.render(scene, camera);
      }
      dispose = gpu.dispose;
      forceContextLoss = gpu.contextLoss;
    },
  };
});

const file = (path: string, size: number, heat = 0): RepositoryCityFile => ({
  path,
  folder: "",
  size,
  heat,
  touches: 0,
  churn: 0,
  fixTouches: 0,
  lastAuthor: "",
  lastAuthorEmail: "",
  lastChangedAt: 0,
  lastCommitSha: "",
});

const files = [
  file("src/main.ts", 420, 0.9),
  file("src/lib/model.ts", 120, 0.3),
  file("src/lib/io.ts", 210, 0.6),
  file("docs/index.md", 12, 0.1),
  file("README.md", 50, 0.8),
];

const radar: CityRadarMarker = {
  id: "r1",
  name: "Ana",
  email: "ana@example.invalid",
  path: "src/main.ts",
  source: "local",
  activeAt: 0,
  color: "#77aa88",
};

function makeCanvas(width = 900, height = 600): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  Object.defineProperty(canvas, "getBoundingClientRect", {
    value: () => new DOMRect(0, 0, width, height),
    configurable: true,
  });
  return canvas;
}

describe("repositoryCityThree coverage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("constructs, sets a scene, resizes, renders and exposes district labels", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let seq = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(++seq, cb);
      return seq;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));

    const canvas = makeCanvas();
    const renderer = new RepositoryCityThreeRenderer(canvas);
    const scene = buildRepositoryCityScene(files);

    renderer.resize(900, 600);
    renderer.setScene(scene);

    expect(gpu.size).toHaveBeenCalled();
    expect(gpu.render).toHaveBeenCalled();

    const labels = renderer.districtLabels();
    // labels exist for districts; visibility depends on projection
    expect(Array.isArray(labels)).toBe(true);
    expect(labels.length).toBe(scene.districts.length);
    for (const label of labels) {
      expect(typeof label.id).toBe("string");
      expect(typeof label.name).toBe("string");
      expect(typeof label.fileCount).toBe("number");
      expect(Number.isFinite(label.x)).toBe(true);
      expect(Number.isFinite(label.y)).toBe(true);
      expect(typeof label.visible).toBe("boolean");
    }

    // Manual render is safe
    renderer.render();
    expect(gpu.render.mock.calls.length).toBeGreaterThan(1);

    renderer.dispose();
    expect(gpu.dispose).toHaveBeenCalled();
    expect(gpu.contextLoss).toHaveBeenCalled();
    expect(frames.size).toBe(0);
  });

  it("handles camera modes, fit, orbit, pan, zoom and focus", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let seq = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(++seq, cb);
      return seq;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));

    const canvas = makeCanvas();
    const renderer = new RepositoryCityThreeRenderer(canvas);
    const scene = buildRepositoryCityScene(files);
    renderer.resize(900, 600);
    renderer.setScene(scene);

    const lastCamera = () => gpu.render.mock.calls.at(-1)![1] as PerspectiveCamera;
    const posBefore = lastCamera().position.clone();

    renderer.setMode("bird");
    renderer.fit("bird");
    renderer.setMode("landscape");
    renderer.fit("landscape");
    renderer.orbit(40, -10);
    renderer.pan(20, 15);
    renderer.zoomAt(1.2);
    renderer.zoomAt(0.8, { x: 100, y: 100 });
    renderer.focus("src/main.ts");

    const posAfter = lastCamera().position.clone();
    expect(posAfter.distanceTo(posBefore)).toBeGreaterThan(0.01);
    expect(posAfter.toArray().every(Number.isFinite)).toBe(true);

    // Focus unknown path should not throw
    renderer.focus("does/not/exist.ts");
    expect(lastCamera().position.toArray().every(Number.isFinite)).toBe(true);

    renderer.dispose();
  });

  it("supports walking mode keyboard movement and speed", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let seq = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(++seq, cb);
      return seq;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));

    const canvas = makeCanvas();
    const renderer = new RepositoryCityThreeRenderer(canvas);
    const scene = buildRepositoryCityScene(files);
    renderer.resize(900, 600);
    renderer.setScene(scene);
    renderer.setMode("walking");
    renderer.setWalkSpeed(1.1);

    const lastCamera = () => gpu.render.mock.calls.at(-1)![1] as PerspectiveCamera;
    expect(lastCamera().position.toArray().every(Number.isFinite)).toBe(true);

    renderer.moveByKeyboard(1, 0, false, 1 / 60);
    renderer.moveByKeyboard(0, 1, true, 1 / 60);
    renderer.moveByKeyboard(-1, -1, false, 1 / 60);

    const after = lastCamera().position.clone();
    // position may be clamped to road; but must remain finite
    expect(after.toArray().every(Number.isFinite)).toBe(true);
    expect(lastCamera().getWorldDirection(new Vector3()).length()).toBeCloseTo(1, 3);

    // no-op movement
    renderer.moveByKeyboard(0, 0, false, 1 / 60);
    expect(lastCamera().position.toArray().every(Number.isFinite)).toBe(true);

    // setting speed clamps
    renderer.setWalkSpeed(100);
    renderer.setWalkSpeed(-5);
    renderer.moveByKeyboard(1, 0, false, 1 / 60);
    expect(lastCamera().position.toArray().every(Number.isFinite)).toBe(true);

    renderer.dispose();
  });

  it("handles hover, heat toggle, radar markers and clear", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let seq = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(++seq, cb);
      return seq;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));

    const canvas = makeCanvas();
    const renderer = new RepositoryCityThreeRenderer(canvas);
    const scene = buildRepositoryCityScene(files);
    renderer.resize(900, 600);
    renderer.setScene(scene);

    renderer.setHeatVisible(false);
    renderer.setHeatVisible(true);
    renderer.setHoveredPath("src/main.ts");
    renderer.setHoveredPath("src/lib/model.ts");
    renderer.setHoveredPath("missing.ts");
    renderer.setHoveredPath("");

    renderer.setRadarMarkers([radar, { ...radar, id: "r2", path: "not-present" }]);
    renderer.setRadarMarkers([]);

    // clear should reset scene without disposing renderer
    renderer.clear();
    renderer.render();
    const labels = renderer.districtLabels();
    expect(labels).toEqual([]);

    // can set scene again after clear
    renderer.setScene(scene);
    expect(renderer.districtLabels().length).toBe(scene.districts.length);

    renderer.dispose();
  });

  it("supports pick and pickDistrict returning null when empty/outside", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let seq = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(++seq, cb);
      return seq;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));

    const canvas = makeCanvas();
    const renderer = new RepositoryCityThreeRenderer(canvas);
    // No scene yet
    expect(renderer.pick(100, 100)).toBeNull();
    expect(renderer.pickDistrict(100, 100)).toBeNull();
    expect(renderer.pickBoat(100, 100)).toBeNull();

    const scene = buildRepositoryCityScene(files);
    renderer.resize(900, 600);
    renderer.setScene(scene);

    // picking far outside should not throw and usually returns null
    const miss = renderer.pick(-1000, -1000);
    expect(miss === null || typeof miss.file.path === "string").toBe(true);
    const missDistrict = renderer.pickDistrict(-1000, -1000);
    expect(missDistrict === null || typeof missDistrict.path === "string").toBe(true);

    renderer.dispose();
    // after dispose picks return null
    expect(renderer.pick(0, 0)).toBeNull();
    expect(renderer.pickDistrict(0, 0)).toBeNull();
    expect(renderer.pickBoat(0, 0)).toBeNull();
  });

  it("handles boat controls safely with and without active boat", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let seq = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(++seq, cb);
      return seq;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));

    const canvas = makeCanvas();
    const renderer = new RepositoryCityThreeRenderer(canvas);
    // large scene so harbors/boats are created
    const big = Array.from({ length: 120 }, (_, i) => file(`src/dir${Math.floor(i / 10)}/file${i}.ts`, 100 + i * 10, (i % 10) / 10));
    const scene = buildRepositoryCityScene(big);
    renderer.resize(1000, 700);
    renderer.setScene(scene);

    // entering unknown boat returns null
    expect(renderer.enterBoat("missing-boat")).toBeNull();

    // These should be safe without active boat
    renderer.setBoatCannonSide("left");
    renderer.setBoatCannonSide("right");
    renderer.setBoatAiming(true);
    renderer.adjustBoatAim(10);
    renderer.adjustBoatAim(-10);
    expect(renderer.fireBoatCannon()).toBe(false);

    // Try to find a boat by scanning screen (best-effort). We don't require a hit;
    // but we do exercise enterBoat path when we can.
    let boatInfo: { id: string; name: string; kind: string } | null = null;
    for (let x = 0; x < 1000 && !boatInfo; x += 50) {
      for (let y = 0; y < 700 && !boatInfo; y += 50) {
        boatInfo = renderer.pickBoat(x, y);
      }
    }
    if (boatInfo) {
      const entered = renderer.enterBoat(boatInfo.id);
      expect(entered?.id).toBe(boatInfo.id);
      renderer.setMode("boat");
      renderer.setBoatAiming(true);
      renderer.adjustBoatAim(5);
      renderer.adjustBoatAim(-5);
      renderer.setBoatCannonSide("left");
      const fired = renderer.fireBoatCannon();
      expect(typeof fired).toBe("boolean");
      renderer.setBoatCannonSide("right");
      renderer.fireBoatCannon();
      renderer.moveByKeyboard(1, 0, false, 1 / 60);
      renderer.moveByKeyboard(0, 1, true, 1 / 60);
      renderer.orbit(10, 5);
      renderer.pan(5, -5); // boat pan/aim path
      renderer.zoomAt(1.1);
      renderer.fit("boat");
    }

    renderer.setBoatAiming(false);
    renderer.setMode("bird");
    renderer.dispose();
  });

  it("advances wave/cannon animation frames when callbacks are run", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let seq = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(++seq, cb);
      return seq;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));

    const canvas = makeCanvas();
    const renderer = new RepositoryCityThreeRenderer(canvas);
    const scene = buildRepositoryCityScene(files);
    renderer.resize(800, 500);
    renderer.setScene(scene);

    // run a few scheduled frames (wave animation uses rAF)
    const step = (time: number) => {
      const pending = [...frames.entries()];
      frames.clear();
      for (const [, cb] of pending) cb(time);
    };
    step(16);
    step(100);
    step(200);

    expect(gpu.render.mock.calls.length).toBeGreaterThan(1);

    renderer.dispose();
    expect(frames.size).toBe(0);
  });

  it("handles empty scene and scene with no districts gracefully", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let seq = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(++seq, cb);
      return seq;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));

    const canvas = makeCanvas();
    const renderer = new RepositoryCityThreeRenderer(canvas);
    const empty = buildRepositoryCityScene([]);
    renderer.resize(400, 300);
    renderer.setScene(empty);
    expect(renderer.districtLabels()).toEqual([]);
    renderer.fit("bird");
    renderer.setMode("walking");
    renderer.moveByKeyboard(1, 0, false, 1 / 60);
    renderer.setMode("boat");
    renderer.dispose();
  });
});
