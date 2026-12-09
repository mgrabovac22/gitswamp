import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { type InstancedMesh, type PerspectiveCamera, type Scene, Points, Vector3 } from "three";
import { clearRepositoryCityCache, findLatestFileCommit, loadRepositoryCity } from "@/features/repository/city/repositoryCityData";
import { buildRepositoryCityScene, drawRepositoryCity, hitTestCity } from "@/features/repository/city/repositoryCityScene";
import { RepositoryCityThreeRenderer } from "@/features/repository/city/repositoryCityThree";
import RepositoryCityPanel from "@/features/repository/city/RepositoryCityPanel.vue";
import { buildGalaxyScene } from "@/view/commit/galaxyLayout";
import { GalaxyThree, GALAXY_DUST_COUNT } from "@/view/commit/galaxyThree";
import type { CityCamera, CityRadarMarker, RepositoryCityFile } from "@/features/repository/city/repositoryCity.types";
import type { CommitInfo } from "@/types";

const gpu = vi.hoisted(() => ({ render: vi.fn<(scene: Scene, camera: PerspectiveCamera) => void>(), dispose: vi.fn(), contextLoss: vi.fn(), size: vi.fn() }));
vi.mock("three", async importActual => {
  const three = await importActual<typeof import("three")>();
  return { ...three, WebGLRenderer: class {
    readonly domElement: HTMLCanvasElement;
    constructor({ canvas }: { canvas: HTMLCanvasElement }) { this.domElement = canvas; }
    setPixelRatio() {}
    getPixelRatio() { return 1; }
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
    renderLists = { dispose: vi.fn() };
  } };
});

describe("Commit Galaxy", () => {
  it("draws finite stars and edges, picks a focused commit and recovers cleanly from lost context", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let sequence = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++sequence, callback);
      return sequence;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    const advance = (time: number) => {
      for (const [id, run] of [...frames]) { frames.delete(id); run(time); }
    };
    const canvas = document.createElement("canvas");
    const lost = vi.fn();
    const onFrame = vi.fn();
    const galaxy = new GalaxyThree(canvas, onFrame, lost);
    const makeCommit = (sha: string, parent_shas: string[], refs: string[]): CommitInfo => ({
      sha, short_sha: sha, parent_shas, refs, author_name: "Ana", author_email: "ana@example.invalid",
      message: sha, timestamp: 1700000000, time_ago: "now",
    });
    const commits = [makeCommit("tip", ["trunk", "feature"], ["main"]), makeCommit("feature", ["root"], ["feature"]), makeCommit("trunk", ["root"], []), makeCommit("root", [], [])];
    const model = buildGalaxyScene(commits, [], "main");
    expect(model.edges.length).toBe(4);
    galaxy.resize(900, 600);
    galaxy.setScene(model, "spiral");
    galaxy.setOptions({ aura: true, depth: true, guides: true, merges: true, rings: true });
    galaxy.setHighlight("tip", "trunk");
    galaxy.setMotion("circling");
    advance(100);
    advance(160);
    const [scene] = gpu.render.mock.calls.at(-1)!;
    const stars: number[] = [];
    scene.traverse(node => { if (node instanceof Points) stars.push(node.geometry.getAttribute("position").count); });
    expect(stars).toEqual(expect.arrayContaining([GALAXY_DUST_COUNT, model.nodes.length, 2, 1]));
    expect(onFrame).toHaveBeenCalled();
    galaxy.setScene(model, "tree");
    expect(galaxy.controls.enableRotate).toBe(false);
    galaxy.focus("tip");
    advance(250);
    const mark = galaxy.project(model.nodes.find(node => node.commit.sha === "tip")!);
    expect(mark.visible).toBe(true);
    expect(galaxy.pick(mark.x, mark.y)?.commit.sha).toBe("tip");
    const lostEvent = new Event("webglcontextlost", { cancelable: true });
    canvas.dispatchEvent(lostEvent);
    expect(lostEvent.defaultPrevented).toBe(true);
    expect(lost).toHaveBeenCalledOnce();
    galaxy.dispose();
    expect(frames.size).toBe(0);
    expect(gpu.contextLoss).toHaveBeenCalledOnce();
  });
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const tip = "a".repeat(40);
const file = (path: string, size: number, heat = 0): RepositoryCityFile => ({
  path, folder: "", size, heat, touches: 0, churn: 0, fixTouches: 0,
  lastAuthor: "", lastAuthorEmail: "", lastChangedAt: 0, lastCommitSha: "",
});
const files = [file("src/main.ts", 420, 0.9), file("src/lib/model.ts", 120), file("src/lib/io.ts", 210), file("docs/index.md", 12), file("README.md", 50)];
const camera: CityCamera = { mode: "bird", zoom: 1, rotation: 0.1, panX: 0, panY: 0 };
const radar: CityRadarMarker = { id: "current", name: "Ana", email: "ana@example.invalid", path: files[0].path, source: "local", activeAt: 0, color: "#77aa88" };

beforeEach(() => {
  clearRepositoryCityCache();
  localStorage.clear();
  vi.clearAllMocks();
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function repoCommands({ unborn = false }: { unborn?: boolean } = {}) {
  ipc.mockImplementation(async (_name, args) => {
    const { args: params } = args as { args: string[] };
    switch (params[0]) {
      case "rev-parse":
        if (unborn || params[2] === "missing^{commit}") throw new Error("unknown revision");
        return tip as never;
      case "ls-tree":
        return files.map(item => "100644 blob " + tip + " " + item.size + "\t" + item.path).join("\0") as never;
      case "ls-files": return "docs/guide.md\0src/index.ts\0" as never;
      case "config": return (params[1] === "user.name" ? "Ana\n" : "ana@example.invalid\n") as never;
      case "log":
        if (params[1] === "-1") return (tip + "\n") as never;
        return ("\x1e" + [tip, "Ana", "ana@example.invalid", "1700000000", "Fix model"].join("\x1f") +
          "\n10\t2\tsrc/main.ts\n-\t-\tdocs/index.md\n") as never;
      default: throw new Error("Unexpected Git read: " + params.join(" "));
    }
  });
}

describe("Repository City", () => {
  it("maps revision activity to real paths and reuses only a matching SHA and history sample", async () => {
    repoCommands();
    const snapshot = await loadRepositoryCity("/city/repo", "missing", 300);
    expect(snapshot).toMatchObject({ refName: "HEAD", headSha: tip, sampledCommits: 1, userName: "Ana" });
    expect(snapshot.files.find(item => item.path === "src/main.ts")).toMatchObject({ size: 420, touches: 1, churn: 12, fixTouches: 1, lastCommitSha: tip });
    expect(snapshot.contributors[0]).toMatchObject({ name: "Ana", commits: 1 });
    expect(await loadRepositoryCity("/city/repo", "HEAD", 300)).toBe(snapshot);
    expect(await loadRepositoryCity("/city/repo", "HEAD", 500)).not.toBe(snapshot);
    clearRepositoryCityCache("/city/repo");
    expect(await loadRepositoryCity("/city/repo", "HEAD", 300)).not.toBe(snapshot);
    expect(await findLatestFileCommit("/city/repo", "HEAD", "src/main.ts")).toBe(tip);
  });

  it("shows indexed and untracked paths in an unborn repository and gives bad-config errors context", async () => {
    repoCommands({ unborn: true });
    const snapshot = await loadRepositoryCity("/city/empty", "main", 0);
    expect(snapshot).toMatchObject({ refName: "working-tree", headSha: "", sampledCommits: 0, contributors: [] });
    expect(snapshot.files.map(item => item.path).sort()).toEqual(["docs/guide.md", "src/index.ts"]);
    ipc.mockRejectedValue("fatal: bad config line 1");
    await expect(loadRepositoryCity("/city/broken", "main", 200)).rejects.toThrow("Fix the repository .git/config");
  });

  it("lays out stable districts and only includes descendants when inspecting a folder", () => {
    const scene = buildRepositoryCityScene(files);
    expect(scene.districts.map(item => item.path).sort()).toEqual(["", "docs", "src"]);
    expect(scene.roads.length).toBeGreaterThan(scene.districts.length);
    expect(scene.parks.length).toBeGreaterThan(0);
    expect([...scene.buildingByPath]).toEqual([...buildRepositoryCityScene([...files].reverse()).buildingByPath]);
    expect(scene.buildingByPath.get("src/main.ts")!.height).toBeGreaterThan(scene.buildingByPath.get("docs/index.md")!.height);
    const scoped = buildRepositoryCityScene([...files, file("src-other/file", 1)], "\\src\\");
    expect(scoped.buildings.map(item => item.file.path).sort()).toEqual(["src/lib/io.ts", "src/lib/model.ts", "src/main.ts"]);
    expect(scoped.districts.map(item => item.path).sort()).toEqual(["src", "src/lib"]);
    expect(buildRepositoryCityScene(files, "absent").buildings).toEqual([]);
  });

  it("draws a minimap and returns pickable projected buildings for the chosen camera", () => {
    const drawing = Object.fromEntries([
      "arc", "beginPath", "clearRect", "closePath", "fill", "fillRect", "fillText", "lineTo", "moveTo", "restore", "roundRect", "save", "stroke",
    ].map(name => [name, vi.fn()]));
    const scene = buildRepositoryCityScene(files);
    const projected = drawRepositoryCity(drawing as unknown as CanvasRenderingContext2D, 1400, 1000, scene, camera, {
      selectedPath: "src/main.ts", hoveredPath: "docs/index.md", showHeat: true, showLabels: true, showMiniMap: true, radarMarkers: [radar],
    });
    expect(projected).toHaveLength(files.length);
    expect(drawing.clearRect).toHaveBeenCalledWith(0, 0, 1400, 1000);
    expect(drawing.fillText.mock.calls.some(([label]) => /map/i.test(String(label)))).toBe(true);
    const target = projected.at(-1)!;
    const center = target.top.reduce((acc, point) => ({ x: acc.x + point.x / 4, y: acc.y + point.y / 4 }), { x: 0, y: 0 });
    expect(hitTestCity(projected, center.x, center.y)?.building.file.path).toBe(target.building.file.path);
    expect(hitTestCity(projected, -100, -100)).toBeNull();
  });

  it("renders real Three scene geometry, navigates the camera and disposes GPU resources", () => {
    let nextFrame = 0;
    const animation = new Map<number, FrameRequestCallback>();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      animation.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => animation.delete(id));
    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 900, 650));
    const instance = new RepositoryCityThreeRenderer(canvas);
    const city = buildRepositoryCityScene(files);
    instance.resize(900, 650);
    instance.setScene(city);
    const [scene, view] = gpu.render.mock.calls.at(-1)!;
    const instances: InstancedMesh[] = [];
    scene.traverse(node => { if ("isInstancedMesh" in node) instances.push(node as InstancedMesh); });
    expect(instances.some(mesh => mesh.count === city.buildings.length)).toBe(true);
    expect(instances.some(mesh => mesh.count > city.buildings.length)).toBe(true);
    const projectedBefore = view.position.clone();
    instance.setMode("landscape");
    instance.orbit(50, 5);
    instance.pan(30, -12);
    instance.zoomAt(1.1, { x: 450, y: 325 });
    instance.focus(files[0].path);
    expect(view.position.distanceTo(projectedBefore)).toBeGreaterThan(1);
    instance.setRadarMarkers([radar, { ...radar, path: "not-present" }]);
    instance.setHeatVisible(false);
    instance.setHoveredPath(files[0].path);
    instance.setHoveredPath(files[1].path);
    instance.setMode("walking");
    instance.setWalkSpeed(1.1);
    instance.moveByKeyboard(1, 0, true);
    instance.orbit(-12, 9);
    expect(view.position.toArray().every(Number.isFinite)).toBe(true);
    expect(instance.districtLabels().every(label => Number.isFinite(label.x))).toBe(true);
    const before = gpu.render.mock.calls.length;
    for (const [id, run] of [...animation]) { animation.delete(id); run(100); }
    expect(gpu.render.mock.calls.length).toBeGreaterThan(before);
    const disposeGeometry = vi.spyOn(instances[0].geometry, "dispose");
    instance.dispose();
    expect(disposeGeometry).toHaveBeenCalled();
    expect(gpu.dispose).toHaveBeenCalledOnce();
    expect(gpu.contextLoss).toHaveBeenCalledOnce();
    expect(animation.size).toBe(0);
    expect(canvas.width).toBe(1);
    expect(instance.pick(450, 325)).toBeNull();
    expect(instance.pickDistrict(450, 325)).toBeNull();
  });

  it("handles keyboard and view controls in a real City panel using the same scene", async () => {
    repoCommands();
    const wrapper = mount(RepositoryCityPanel, {
      attachTo: document.body,
      props: { repoPath: "/city/panel", branches: [{ name: "main", is_head: true, is_remote: false, upstream: null, ahead: 0, behind: 0 }], currentBranch: "main", workingFilePaths: ["src/main.ts"] },
    });
    try {
      await flushPromises();
      await vi.waitFor(() => expect(gpu.render.mock.calls.some(([scene]) => scene.children.length > 6)).toBe(true));
      await wrapper.get('button[title="Walking mode"]').trigger("click");
      expect(wrapper.find('[title="Walking speed"]').exists()).toBe(true);
      await wrapper.get('[title="Walking speed"] input').setValue("1.15");
      expect(wrapper.get('[title="Walking speed"]').text()).toContain("1.15");
      await wrapper.get('button[title="Heat layer"]').trigger("click");
      await wrapper.get('button[title="Team radar"]').trigger("click");
      await wrapper.get('button[title="Zoom in"]').trigger("click");
      await wrapper.get('button[title="Fit city"]').trigger("click");
      await wrapper.get('button[title="Bird view"]').trigger("click");
      expect(wrapper.find('[title="Walking speed"]').exists()).toBe(false);
      const [, current] = gpu.render.mock.calls.at(-1)!;
      expect(new Vector3().copy(current.position).length()).toBeGreaterThan(40);
    } finally {
      wrapper.unmount();
    }
    expect(gpu.contextLoss).toHaveBeenCalledOnce();
  });
});
