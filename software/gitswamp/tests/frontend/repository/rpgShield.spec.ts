import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import GitRpgShield from "@/features/repository/rpg/GitRpgShield.vue";
import { GIT_RPG_ROLES, getGitRpgRole } from "@/features/repository/rpg/gitRpgProfiler";

describe("GitRpgShield", () => {
  it("renders a distinct icon branch for every defined role", () => {
    const rendered = new Set<string>();
    for (const role of GIT_RPG_ROLES) {
      const wrapper = mount(GitRpgShield, { props: { role } });
      const svg = wrapper.find("svg");
      expect(svg.exists()).toBe(true);
      const markup = wrapper.html();
      expect(markup).toContain("git-rpg-shield-header");
      expect(markup).not.toContain("git-rpg-shield-loading");
      expect(markup).toContain(`--rpg-accent: ${role.accent}`);
      rendered.add(markup.replace(/--rpg-[a-z-]+: [^;]+;/g, ""));
    }
    // Every role should map to its own icon shape.
    expect(rendered.size).toBe(GIT_RPG_ROLES.length);
  });

  it("falls back to the diamond icon while keeping the role accent for unknown roles", () => {
    const role = { ...getGitRpgRole("surgeon"), id: "mystery" };
    const known = mount(GitRpgShield, { props: { role: getGitRpgRole("surgeon") } });
    const unknown = mount(GitRpgShield, { props: { role } });
    expect(unknown.html()).not.toBe(known.html());
    expect(unknown.html()).toContain(`--rpg-accent: ${role.accent}`);
    // Palette also falls back when the role id is unknown.
    expect(unknown.html()).toContain("--rpg-icon-a: #94a3b8");
    expect(unknown.html()).toContain("--rpg-icon-b: #38bdf8");
    // Diamond fallback has the generic inner path.
    expect(unknown.findAll("g path")).toHaveLength(2);
  });

  it("renders the default diamond when no role is supplied", () => {
    const wrapper = mount(GitRpgShield);
    expect(wrapper.html()).toContain("git-rpg-shield-header");
    expect(wrapper.html()).toContain("--rpg-accent: #64748b");
    expect(wrapper.html()).toContain("--rpg-icon-a: #94a3b8");
    expect(wrapper.html()).toContain("--rpg-icon-b: #38bdf8");
  });

  it("applies loading and help-size modifiers", () => {
    const wrapper = mount(GitRpgShield, {
      props: { role: getGitRpgRole("gardener"), loading: true, size: "help" },
    });
    expect(wrapper.html()).toContain("git-rpg-shield-help");
    expect(wrapper.html()).toContain("git-rpg-shield-loading");
    expect(wrapper.attributes("aria-hidden")).toBe("true");
  });

  it("uses accent colors from the role definition", () => {
    const role = { ...getGitRpgRole("architect"), accent: "#123456" };
    const wrapper = mount(GitRpgShield, { props: { role } });
    expect(wrapper.html()).toContain("--rpg-accent: #123456");
    expect(wrapper.html()).toContain("--rpg-icon-a: #38bdf8");
    expect(wrapper.html()).toContain("--rpg-icon-b: #facc15");
  });
});
