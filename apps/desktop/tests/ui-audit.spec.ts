import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { CDPSession } from "playwright-core";

type Theme = "light" | "dark";
type Surface = "solid" | "glass";
type Density = "compact" | "default" | "comfortable";

interface Prefs {
  version: 1;
  theme: Theme | "system";
  surface: Surface;
  accent: string;
  customAccent: string;
  density: Density;
}

const BASE_PREFS: Prefs = {
  version: 1,
  theme: "light",
  surface: "solid",
  accent: "blue",
  customAccent: "#0a84ff",
  density: "default",
};

const DENSITY_HEIGHT: Record<Density, number> = {
  compact: 26,
  default: 29,
  comfortable: 34,
};

const DENSITY_LABEL: Record<Density, string> = {
  compact: "Compact",
  default: "Default",
  comfortable: "Comfortable",
};

interface BootOptions {
  theme?: Theme | "system";
  surface?: Surface;
  accent?: string;
  customAccent?: string;
  density?: Density;
  fixture?: "design-studio" | "empty" | "stress" | "bulk";
  seed?: boolean;
  tauri?: boolean;
  colorScheme?: "light" | "dark";
}

async function boot(page: Page, options: BootOptions = {}): Promise<string[]> {
  const prefs: Prefs = {
    ...BASE_PREFS,
    theme: options.theme ?? BASE_PREFS.theme,
    surface: options.surface ?? BASE_PREFS.surface,
    accent: options.accent ?? BASE_PREFS.accent,
    customAccent: options.customAccent ?? BASE_PREFS.customAccent,
    density: options.density ?? BASE_PREFS.density,
  };
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      errors.push(`${message.type()}: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));

  if (options.seed !== false) {
    await page.addInitScript((value) => {
      window.localStorage.setItem("slabbase.appearance.v1", JSON.stringify(value));
    }, prefs);
  }
  if (options.tauri) {
    await page.addInitScript(() => {
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 0,
        invoke: async () => 0,
      };
    });
  }
  if (options.colorScheme) {
    await page.emulateMedia({ colorScheme: options.colorScheme });
  }

  const fixture = options.fixture ?? "design-studio";
  await page.goto(`/?fixture=${fixture}`);
  await expect(page.getByTestId("toolbar")).toBeVisible();
  if (fixture === "empty") {
    await expect(page.getByTestId("empty-workspace")).toBeVisible();
  } else {
    await expect(page.getByTestId("grid-pane")).toBeVisible();
  }
  await page.evaluate(() => document.fonts.ready);
  return errors;
}

const transparencySessions = new WeakMap<Page, CDPSession>();

async function setReducedTransparency(
  page: Page,
  value: "reduce" | "no-preference",
): Promise<void> {
  let cdp = transparencySessions.get(page);
  if (!cdp) {
    cdp = await page.context().newCDPSession(page);
    transparencySessions.set(page, cdp);
  }
  await cdp.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-transparency", value }],
  });
}

async function settleLayout(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

async function ensureSidebar(page: Page): Promise<void> {
  const sidebar = page.getByTestId("sidebar");
  let box = await sidebar.boundingBox();
  if (box && box.x >= 0) return;

  await page.waitForFunction(() => {
    const node = document.querySelector<HTMLElement>('[data-testid="sidebar"]');
    const toggle = document.querySelector<HTMLElement>('[data-testid="sidebar-toggle"]');
    return Boolean(node && node.getBoundingClientRect().x >= 0) || Boolean(toggle);
  });

  box = await sidebar.boundingBox();
  if (!box || box.x < 0) {
    const toggle = page.getByTestId("sidebar-toggle");
    if ((await toggle.count()) > 0 && (await toggle.isVisible())) {
      await toggle.click();
    }
  }
  await page.waitForFunction(() => {
    const node = document.querySelector<HTMLElement>('[data-testid="sidebar"]');
    return node ? node.getBoundingClientRect().x >= 0 : false;
  });
}

async function selectTable(page: Page, table: string): Promise<void> {
  await ensureSidebar(page);
  await page.getByTestId("sidebar").getByText(table, { exact: true }).click();
  await expect(page.getByTestId("grid-pane")).toBeVisible();
  await expect(page.getByTestId("sidebar").locator(".source-row.active")).toContainText(table);
  await expect(page.getByTestId("grid-row").first()).toBeVisible();
}

async function selectSidebarItem(page: Page, label: string): Promise<void> {
  await ensureSidebar(page);
  await page.getByTestId("sidebar").getByText(label, { exact: true }).click();
}

async function openInspector(page: Page): Promise<void> {
  await page.locator('[data-testid="grid-row"]').first().click();
  await expect(page.getByTestId("inspector")).toBeVisible();
}

declare global {
  interface Window {
    __slabTestReleaseFixtureCall?: () => void;
  }
}

async function mockImport(page: Page) {
  await page.evaluate(async () => {
    const { api } = await import("/src/api.ts");
    Reflect.set(window, "__TAURI_INTERNALS__", { invoke: async () => "clients.csv" });
    api.previewImport = async () => ({
      columns: [{ name: "Name", ty: "text", nullable: false, samples: ["Sample"] }],
      format: "csv", rowsScanned: 1, inferenceLimited: false, inferenceRows: 1,
      issues: [], sample: [{ rowNumber: 1, values: ["Sample"] }],
    });
    api.validateImport = async () => ({ validRows: 1, rows: 1, issues: [] });
    // IPC returns a fresh object even when the schema hasn't changed.
    const readSchema = api.getSchema;
    api.getSchema = async () => structuredClone(await readSchema());
    api.applyImport = async () => ({ inserted: 1, skipped: 0, issues: [] });
  });
}

async function validatedImport(page: Page) {
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("button", { name: "Choose file" }).click();
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "Validate rows" }).click();
  const apply = page.getByRole("button", { name: "Import into Clients" });
  await expect(apply).toBeEnabled();
  return apply;
}

async function mockPdfExport(page: Page) {
  await page.evaluate(async () => {
    const { api } = await import("/src/api.ts");
    Reflect.set(window, "__TAURI_INTERNALS__", { invoke: async () => "clients.pdf" });
    api.exportTablePdf = async () => ({ truncated: true, rows: 25_000, pages: 800 });
  });
}

async function pauseFixtureCall(
  page: Page,
  method: "saveLayout" | "getSchema" | "readRecord" | "auditEntries" | "updateRow" | "pageRows" | "renderFormHtml" | "previewImport"
    | "insertRow" | "undoState" | "workspaceInfo" | "integrityCheck" | "exportTablePdf" | "applyImport" | "search",
  failureCode?: string,
) {
  await page.evaluate(async ({ path, method, failureCode }) => {
    const { api, SlabError } = await import(path) as typeof import("../src/api");
    const invoke = api[method];
    Reflect.set(api, method, async (...args: unknown[]) => {
      Reflect.set(api, method, invoke);
      await new Promise<void>((resolve) => {
        window.__slabTestReleaseFixtureCall = resolve;
      });
      delete window.__slabTestReleaseFixtureCall;
      if (failureCode) throw new SlabError(failureCode, "Record read interrupted");
      return Reflect.apply(invoke, api, args);
    });
  }, { path: "/src/api.ts", method, failureCode });

  return {
    started: () => page.waitForFunction(() => Boolean(window.__slabTestReleaseFixtureCall)),
    release: () => page.evaluate(() => window.__slabTestReleaseFixtureCall?.()),
  };
}

async function createNamedRecord(page: Page, name: string): Promise<void> {
  await page.getByTestId("sub-toolbar").getByRole("button", { name: "+ New Record" }).click();
  const inspector = page.getByTestId("inspector");
  await inspector.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await inspector.getByRole("button", { name: "Create Record" }).click();
  await expect(inspector.getByRole("heading", { name })).toBeVisible();
}

async function runHistoryAction(page: Page, action: "undo" | "redo"): Promise<void> {
  const shortcut = action === "undo" ? "⌘Z" : "⇧⌘Z";
  await page.getByTestId("toolbar").locator(`button[title$="(${shortcut})"]`).click();
}

const VIEWS: Array<{
  name: string;
  fixture?: "design-studio" | "empty" | "stress";
  status: string;
  open: (page: Page) => Promise<void>;
}> = [
  {
    name: "empty workspace",
    fixture: "empty",
    status: "No tables yet",
    open: async () => {},
  },
  {
    name: "clients table",
    status: "3 rows",
    open: async () => {},
  },
  {
    name: "clients with inspector",
    status: "3 rows",
    open: async (page) => {
      await openInspector(page);
    },
  },
  {
    name: "invoices with portal",
    status: "4 rows",
    open: async (page) => {
      await selectTable(page, "Invoices");
      await openInspector(page);
      await expect(page.getByTestId("portal-scroll")).toBeVisible();
      await page.locator(".record-scroll").evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      });
    },
  },
  {
    name: "form studio",
    status: "8 items",
    open: async (page) => {
      await page.getByRole("tab", { name: "Form" }).click();
      await expect(page.locator(".studio")).toBeVisible();
    },
  },
  {
    name: "relations and schema",
    status: "4 tables",
    open: async (page) => {
      await selectSidebarItem(page, "Relations & Schema");
      await expect(page.locator(".schema-view")).toBeVisible();
    },
  },
  {
    name: "audit log",
    status: "audit entries",
    open: async (page) => {
      await selectSidebarItem(page, "Audit Log");
      await expect(page.getByTestId("audit-drawer")).toBeVisible();
    },
  },
  {
    name: "command palette",
    status: "3 rows",
    open: async (page) => {
      await page.getByTestId("search-trigger").click();
      await expect(page.getByTestId("command-palette")).toBeVisible();
    },
  },
  {
    name: "appearance popover",
    status: "3 rows",
    open: async (page) => {
      await page.getByTestId("appearance-button").click();
      await expect(page.getByTestId("appearance-popover")).toBeVisible();
    },
  },
];

function rounded(value: number): number {
  return Math.round(value * 100) / 100;
}

async function assertViewport(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const root = document.getElementById("root");
    const html = document.documentElement;
    const bodyRect = document.body.getBoundingClientRect();
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      clientWidth: html.clientWidth,
      clientHeight: html.clientHeight,
      docWidth: html.scrollWidth,
      docHeight: html.scrollHeight,
      bodyWidth: document.body.scrollWidth,
      bodyHeight: document.body.scrollHeight,
      bodyLeft: bodyRect.left,
      bodyTop: bodyRect.top,
      rootWidth: root?.scrollWidth ?? 0,
      rootHeight: root?.scrollHeight ?? 0,
    };
  });
  const detail = JSON.stringify(metrics);
  expect(metrics.bodyLeft, `body must start at the viewport origin: ${detail}`).toBe(0);
  expect(metrics.bodyTop, `body must start at the viewport origin: ${detail}`).toBe(0);
  expect(metrics.docWidth, `document overflows horizontally: ${detail}`).toBeLessThanOrEqual(
    metrics.clientWidth,
  );
  expect(metrics.docHeight, `document overflows vertically: ${detail}`).toBeLessThanOrEqual(
    metrics.clientHeight,
  );
  expect(metrics.bodyWidth, `body overflows horizontally: ${detail}`).toBeLessThanOrEqual(
    metrics.clientWidth,
  );
  expect(metrics.bodyHeight, `body overflows vertically: ${detail}`).toBeLessThanOrEqual(
    metrics.clientHeight,
  );
  expect(metrics.rootWidth, `#root overflows horizontally: ${detail}`).toBeLessThanOrEqual(
    metrics.clientWidth,
  );
  expect(metrics.rootHeight, `#root overflows vertically: ${detail}`).toBeLessThanOrEqual(
    metrics.clientHeight,
  );
  expect(metrics.docWidth).toBeLessThanOrEqual(metrics.innerWidth);
  expect(metrics.docHeight).toBeLessThanOrEqual(metrics.innerHeight);
}

async function assertChromeContainment(page: Page): Promise<void> {
  const selectors = [
    '[data-testid="sidebar"]',
    '[data-testid="toolbar"]',
    '[data-testid="sub-toolbar"]',
    '[data-testid="inspector"]',
    '[data-testid="status-bar"]',
    '[data-testid="command-palette"]',
    '[data-testid="audit-drawer"]',
    '[data-testid="appearance-popover"]',
    '[data-testid="schema-dialog"]',
    '[data-testid="import-dialog"]',
    '[data-testid="print-dialog"]',
  ];

  const entries = await page.evaluate((selectors: string[]) => {
    return selectors.map((selector) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) return { selector, info: null };
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (
        style.visibility === "hidden" ||
        rect.right <= 0 ||
        rect.left >= window.innerWidth ||
        rect.width === 0
      ) {
        return { selector, info: null };
      }
      const children = Array.from(element.querySelectorAll<HTMLElement>("*"))
        .filter((node) => !node.closest('[data-testid="portal-scroll"]'))
        .map((node) => {
          const child = node.getBoundingClientRect();
          const className =
            typeof node.className === "string" ? node.className : String(node.className.baseVal);
          return {
            left: child.left,
            right: child.right,
            width: child.width,
            tag: node.tagName,
            className,
          };
        })
        .filter((child) => child.width > 0);
      return {
        selector,
        info: {
          rect: {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          },
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          children,
        },
      };
    });
  }, selectors);

  for (const { selector, info } of entries) {
    if (!info) continue;
    expect(info.scrollWidth, `${selector} scrollWidth`).toBeLessThanOrEqual(
      info.clientWidth + 1,
    );
    for (const child of info.children) {
      expect(
        child.left,
        `${selector} child ${child.tag}.${child.className} left`,
      ).toBeGreaterThanOrEqual(info.rect.left - 1);
      expect(
        child.right,
        `${selector} child ${child.tag}.${child.className} right`,
      ).toBeLessThanOrEqual(info.rect.right + 1);
    }
  }
}

async function assertTextNotClipped(page: Page): Promise<void> {
  const selectors = [
    ".toolbar button",
    ".workspace-switcher .workspace-name",
    ".view-switcher button",
    ".table-toolbar button",
    ".source-row",
    ".source-heading",
    ".source-name",
    ".source-count",
    ".grid-head-cell .column-name",
    ".portal-header .portal-title",
    ".portal-header .text-button",
    ".portal-grid-head .portal-column-name",
    ".statusbar span",
    ".record-heading h2",
    ".record-header .eyebrow",
    ".field-label",
    ".appearance-head span",
    ".appearance-label",
    ".appearance-segment button",
    ".palette-row > span",
  ];

  const failures = await page.evaluate((selectors: string[]) => {
    const issues: string[] = [];
    for (const selector of selectors) {
      for (const node of document.querySelectorAll<HTMLElement>(selector)) {
        const rect = node.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (getComputedStyle(node).visibility === "hidden") continue;
        const text = (node.textContent ?? "").trim();
        if (!text || node.clientWidth === 0) continue;
        if (node.scrollWidth > node.clientWidth + 1) {
          issues.push(
            `${selector} text "${text}" width ${node.scrollWidth} > ${node.clientWidth}`,
          );
        }
        if (node.scrollHeight > node.clientHeight + 1) {
          issues.push(
            `${selector} text "${text}" height ${node.scrollHeight} > ${node.clientHeight}`,
          );
        }
      }
    }
    return issues;
  }, selectors);
  expect(failures, failures.join("\n")).toEqual([]);
}

async function assertNoOverlap(page: Page): Promise<void> {
  const groups = await page.evaluate(() => {
    const toolbar = document.querySelector<HTMLElement>('[data-testid="toolbar"]');
    const sub = document.querySelector<HTMLElement>('[data-testid="sub-toolbar"]');
    const status = document.querySelector<HTMLElement>('[data-testid="status-bar"]');
    const inspector = document.querySelector<HTMLElement>('[data-testid="inspector"]');
    const portal = document.querySelector<HTMLElement>(".portal-header");

    const collect = (root: HTMLElement | null, selector: string) => {
      if (!root) return [];
      return Array.from(root.querySelectorAll<HTMLElement>(selector))
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== "hidden";
        })
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            selector,
            className: element.className,
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
          };
        })
        .sort((left, right) => left.left - right.left);
    };

    return {
      toolbar: collect(
        toolbar,
        ':scope > .toolbar-left > button, :scope > .toolbar-left > .workspace-anchor, :scope > .toolbar-center > .view-switcher, :scope > .toolbar-center > .search-trigger, :scope > .toolbar-right > .toolbar-group > *, :scope > .toolbar-right > .toolbar-divider',
      ),
      sub: collect(sub, ":scope > *"),
      status: collect(status, ".status-left > *, .status-right > *"),
      inspector: collect(inspector, ".record-header > *"),
      portal: collect(portal, ":scope > *"),
    };
  });

  for (const [name, controls] of Object.entries(groups)) {
    for (let index = 1; index < controls.length; index += 1) {
      const previous = controls[index - 1];
      const current = controls[index];
      if (!previous || !current) continue;
      if (Math.abs(previous.top - current.top) > 4) continue;
      expect(
        current.left,
        `${name} overlap: ${previous.className} -> ${current.className}`,
      ).toBeGreaterThanOrEqual(previous.right + 4);
    }
  }
}

async function assertLayout(page: Page): Promise<void> {
  await assertViewport(page);
  await assertChromeContainment(page);
  await assertTextNotClipped(page);
  await assertNoOverlap(page);
}

async function getRect(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    };
  });
}

async function computedColor(page: Page, selector: string): Promise<string> {
  return page.locator(selector).first().evaluate((element) => getComputedStyle(element).backgroundColor);
}

function expectGlassBlurToken(blur: string): void {
  expect(blur).toContain("blur(28px)");
}

function expectGlassBackdrop(filter: string): void {
  // Chrome clamps the used backdrop-filter to blur(0px) saturate(1) when macOS
  // Reduce Transparency is on, even after the media query is emulated.
  expect(filter).toMatch(/^blur\((?:28|0)px\) saturate\((?:2|1)\)$/);
}

function alphaOf(color: string): number {
  const rgba = color.match(/rgba?\([^)]*?,\s*([\d.]+)\)/);
  if (rgba?.[1]) return Number(rgba[1]);
  const slash = color.match(/\/\s*([\d.]+)\s*\)/);
  if (slash?.[1]) return Number(slash[1]);
  return 1;
}

function channel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.04045
    ? normalized / 12.92
    : Math.pow((normalized + 0.055) / 1.055, 2.4);
}


function hexLuminance(hex: string): number {
  const normalized = hex.trim().replace("#", "");
  const value =
    normalized.length === 3
      ? normalized
          .split("")
          .map((part) => `${part}${part}`)
          .join("")
      : normalized;
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastHex(left: string, right: string): number {
  const a = hexLuminance(left);
  const b = hexLuminance(right);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

function luminance(color: string): number {
  const match = color.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
  if (!match) return 0;
  return (
    0.2126 * channel(Number(match[1])) +
    0.7152 * channel(Number(match[2])) +
    0.0722 * channel(Number(match[3]))
  );
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`views (${theme})`, () => {
    for (const view of VIEWS) {
      test(view.name, async ({ page }) => {
        const errors = await boot(page, {
          theme,
          fixture: view.fixture,
        });
        await view.open(page);
        await expect(page.getByTestId("status-bar")).toContainText(view.status);
        await assertLayout(page);
        expect(errors, "console errors and warnings").toEqual([]);
      });
    }
  });
}

test.describe("geometry", () => {
  test("shell rhythm matches the contract", async ({ page }) => {
    const errors = await boot(page);
    await ensureSidebar(page);

    const viewport = page.viewportSize();
    if (!viewport) throw new Error("missing viewport");
    const toolbar = await getRect(page, '[data-testid="toolbar"]');
    const sub = await getRect(page, '[data-testid="sub-toolbar"]');
    const status = await getRect(page, '[data-testid="status-bar"]');
    const sidebar = await getRect(page, '[data-testid="sidebar"]');
    const row = await getRect(page, ".source-row");
    const filter = await getRect(page, ".table-filter");
    const select = await getRect(page, ".toolbar-select");
    const search = await getRect(page, ".search-trigger");
    const switcher = await getRect(page, '[data-testid="workspace-switcher"]');

    expect(toolbar.height).toBe(48);
    expect(sub.height).toBe(44);
    expect(status.height).toBe(26);
    expect(sidebar.width).toBe(240);
    expect(sidebar.top).toBe(0);
    expect(sidebar.bottom).toBe(viewport.height);
    expect(row.height).toBe(30);
    expect(row.left - sidebar.left).toBeGreaterThanOrEqual(10);
    expect(filter.height).toBe(28);
    expect(select.height).toBe(28);
    expect(search.height).toBe(28);
    expect(search.top - toolbar.top).toBeGreaterThanOrEqual(8);
    expect(toolbar.bottom - search.bottom).toBeGreaterThanOrEqual(8);

    const firstStatus = await getRect(page, ".status-left > *");
    expect(firstStatus.left - status.left).toBeGreaterThanOrEqual(16);

    const sections = await page.locator(".source-section").evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom };
      }),
    );
    for (let index = 1; index < sections.length; index += 1) {
      const previous = sections[index - 1];
      const current = sections[index];
      if (!previous || !current) continue;
      expect(current.top - previous.bottom).toBeGreaterThanOrEqual(16);
    }

    const axes = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".source-section"))
        .map((section) => {
          const plus = section
            .querySelector(".source-heading .icon-control svg")
            ?.getBoundingClientRect();
          const count = section.querySelector(".source-count")?.getBoundingClientRect();
          return plus && count ? { plus: plus.right, count: count.right } : null;
        })
        .filter((value): value is { plus: number; count: number } => value !== null),
    );
    expect(axes.length).toBeGreaterThan(0);
    for (const axis of axes) {
      expect(Math.abs(axis.plus - axis.count)).toBeLessThanOrEqual(2);
    }

    if (viewport.width >= 1080) {
      expect(switcher.left).toBeGreaterThanOrEqual(sidebar.right + 12);
    } else {
      await page.keyboard.press("Escape");
    }
    await page.locator('[data-testid="grid-row"]').first().click();
    await expect(page.getByTestId("inspector")).toBeVisible();
    const inspector = await getRect(page, '[data-testid="inspector"]');
    expect(inspector.width).toBe(viewport.width < 1200 ? 420 : 360);
    const firstField = await getRect(page, ".record-form .form-item");
    expect(firstField.left - inspector.left).toBeGreaterThanOrEqual(14);
    expect(errors).toEqual([]);
  });

  test("numeric headers share the cell axis", async ({ page }) => {
    const errors = await boot(page);
    await selectTable(page, "Projects");
    await expect(page.locator('.grid-cell[data-column="Budget"]').first()).toBeVisible();
    const axis = await page.evaluate(() => {
      const idHeader = document.querySelector<HTMLElement>(".id-header span:last-child");
      const idCell = document.querySelector<HTMLElement>(".id-cell .cell-text");
      const budgetHeader = document.querySelector<HTMLElement>(
        '.grid-head-cell[data-column="Budget"] .column-name',
      );
      const budgetCell = document.querySelector<HTMLElement>(
        '.grid-cell[data-column="Budget"] .cell-text',
      );
      return {
        idHeader: idHeader?.getBoundingClientRect().right ?? 0,
        idCell: idCell?.getBoundingClientRect().right ?? 0,
        budgetHeader: budgetHeader?.getBoundingClientRect().right ?? 0,
        budgetCell: budgetCell?.getBoundingClientRect().right ?? 0,
      };
    });
    expect(Math.abs(axis.idHeader - axis.idCell)).toBeLessThanOrEqual(1);
    expect(Math.abs(axis.budgetHeader - axis.budgetCell)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });

  test("schema rows and graph metadata align", async ({ page }) => {
    const errors = await boot(page);
    await selectSidebarItem(page, "Relations & Schema");
    await expect(page.locator(".schema-view")).toBeVisible();
    const typeLefts = await page.locator(".manage-type").evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().left),
    );
    expect(typeLefts.length).toBeGreaterThan(0);
    const first = typeLefts[0] ?? 0;
    for (const left of typeLefts) {
      expect(Math.abs(left - first)).toBeLessThanOrEqual(1);
    }
    const metadata = await page
      .locator(".schema-node-meta")
      .first()
      .evaluate((element) =>
        Array.from(element.children).map((child) => ({
          top: child.getBoundingClientRect().top,
          text: (child.textContent ?? "").trim(),
        })),
      );
    expect(metadata).toHaveLength(2);
    expect(metadata[1]?.text).toContain("out");
    expect(metadata[1]?.text).toContain("in");
    expect(metadata[1]?.top ?? 0).toBeGreaterThan(metadata[0]?.top ?? 0);
    expect(errors).toEqual([]);
  });

  test("max pane widths preserve the grid budget", async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem("slabbase.sidebarWidth", "300");
      window.localStorage.setItem("slabbase.inspectorWidth", "480");
    });
    const errors = await boot(page);
    await openInspector(page);
    await assertViewport(page);
    await assertChromeContainment(page);
    const grid = await getRect(page, '[data-testid="grid-pane"]');
    expect(grid.width).toBeGreaterThanOrEqual(480);
    const sub = await page.getByTestId("sub-toolbar").evaluate((element) => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    }));
    expect(sub.scrollWidth).toBeLessThanOrEqual(sub.clientWidth + 1);
    expect(errors).toEqual([]);
  });

  test("density keeps virtual rows aligned", async ({ page }) => {
    const errors = await boot(page);
    await selectTable(page, "Invoices");
    await openInspector(page);
    await expect(page.getByTestId("portal-scroll")).toBeVisible();
    await page.locator(".record-scroll").evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });

    for (const density of ["compact", "default", "comfortable"] as const) {
      const expected = DENSITY_HEIGHT[density];
      await page.getByTestId("appearance-button").click();
      await page.getByTestId("appearance-popover").getByRole("button", {
        name: DENSITY_LABEL[density],
        exact: true,
      }).click();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("appearance-popover")).toBeHidden();

      const geometry = await page.evaluate(() => {
        const cssRow = getComputedStyle(document.documentElement).getPropertyValue("--row-h");
        const rows = Array.from(document.querySelectorAll<HTMLElement>(".grid-row")).map((row) => {
          const rect = row.getBoundingClientRect();
          const transform = getComputedStyle(row).transform;
          return { height: rect.height, transform };
        });
        const portalRows = Array.from(
          document.querySelectorAll<HTMLElement>(".portal-grid-row"),
        ).map((row) => {
          const rect = row.getBoundingClientRect();
          return { height: rect.height };
        });
        const portalSpacer = document.querySelector<HTMLElement>(".portal-spacer");
        return {
          cssRow: cssRow.trim(),
          rows,
          portalRows,
          portalSpacer: portalSpacer?.getBoundingClientRect().height ?? 0,
          portalRowsTotal: document.querySelectorAll(".portal-grid-row").length,
        };
      });

      expect(geometry.cssRow).toBe(`${expected}px`);
      for (const row of geometry.rows) {
        expect(row.height).toBe(expected);
        if (row.transform !== "none") {
          const values = row.transform.match(/matrix\(1, 0, 0, 1, 0, ([\d.-]+)\)/);
          if (values?.[1]) {
            expect(Math.abs(Number(values[1]) % expected)).toBeLessThanOrEqual(0.01);
          }
        }
      }
      for (const row of geometry.portalRows) {
        expect(row.height).toBe(expected);
      }
      expect(geometry.portalSpacer).toBeGreaterThanOrEqual(
        geometry.portalRowsTotal * expected - 1,
      );
    }
    expect(errors).toEqual([]);
  });
});

test.describe("interaction polish", () => {
  test("focus rings follow keyboard intent", async ({ page }) => {
    const errors = await boot(page);
    await page.getByRole("tab", { name: "Table" }).click();
    const pointerFocus = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement;
      return {
        outlineStyle: getComputedStyle(active).outlineStyle,
        outlineWidth: getComputedStyle(active).outlineWidth,
      };
    });
    expect(pointerFocus.outlineStyle).toBe("none");

    // The view tabs are one tab stop; the arrow keys move between them.
    await page.keyboard.press("ArrowRight");
    const keyboardFocus = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement;
      return {
        visible: active.matches(":focus-visible"),
        outlineWidth: getComputedStyle(active).outlineWidth,
      };
    });
    expect(keyboardFocus.visible).toBe(true);
    expect(keyboardFocus.outlineWidth).toBe("2px");

    const trigger = page.getByTestId("search-trigger");
    await trigger.click();
    await expect(page.getByTestId("command-palette")).toBeVisible();
    for (let index = 0; index < 20; index += 1) {
      await page.keyboard.press("Tab");
      const inside = await page.evaluate(() =>
        document
          .querySelector('[data-testid="command-palette"]')
          ?.contains(document.activeElement),
      );
      expect(inside).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("command-palette")).toBeHidden();
    expect(await trigger.evaluate((node) => node === document.activeElement)).toBe(true);
    expect(errors).toEqual([]);
  });

  test("window blur neutralizes active tints", async ({ page }) => {
    const errors = await boot(page);
    const row = page.locator(".source-row.active");
    await expect(row).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    expect(
      await page.locator("html").getAttribute("data-window-focused"),
    ).toBe("false");
    await expect
      .poll(() => row.evaluate((element) => getComputedStyle(element).backgroundColor))
      .toBe("rgba(128, 128, 128, 0.16)");
    const inactive = await row.evaluate((element) => getComputedStyle(element).backgroundColor);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    expect(
      await page.locator("html").getAttribute("data-window-focused"),
    ).toBe("true");
    await expect
      .poll(() => row.evaluate((element) => getComputedStyle(element).backgroundColor))
      .not.toBe(inactive);
    expect(errors).toEqual([]);
  });

  test("context menu clamps and dismisses", async ({ page }) => {
    const errors = await boot(page);
    await page.setViewportSize({ width: 1280, height: 360 });
    await page.waitForFunction(() => {
      const node = document.querySelector<HTMLElement>('[data-testid="sidebar"]');
      return Boolean(node && node.getBoundingClientRect().x >= 0);
    });
    await selectTable(page, "Line Items");
    const viewport = page.viewportSize();
    if (!viewport) throw new Error("missing viewport");
    await page.mouse.click(viewport.width - 12, 140, { button: "right" });
    const menu = page.getByTestId("context-menu");
    await expect(menu).toBeVisible();
    const box = await menu.boundingBox();
    if (!box) throw new Error("missing context menu box");
    expect(box.x).toBeGreaterThanOrEqual(8);
    expect(box.y).toBeGreaterThanOrEqual(8);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width - 8);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height - 8);
    await expect(menu).toBeFocused();
    const actions = menu.getByRole("menuitem");
    await page.keyboard.press("ArrowUp");
    await expect(actions.last()).toBeFocused();
    await page.keyboard.press("Home");
    await expect(actions.first()).toBeFocused();
    await page.keyboard.press("End");
    await expect(actions.last()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    await page.mouse.click(viewport.width - 12, 140, { button: "right" });
    await expect(menu).toBeVisible();
    await page.mouse.move(400, 220);
    await page.mouse.wheel(0, 120);
    await expect(menu).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("reduced motion collapses surfaces", async ({ page }) => {
    const errors = await boot(page);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.getByTestId("search-trigger").click();
    await expect(page.getByTestId("command-palette")).toBeVisible();
    const normalPalette = await page
      .getByTestId("command-palette")
      .evaluate((element) => getComputedStyle(element).animationDuration);
    expect(Number.parseFloat(normalPalette)).toBeGreaterThanOrEqual(0.1);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("command-palette")).toBeHidden();

    await selectSidebarItem(page, "Audit Log");
    const drawer = page.getByTestId("audit-drawer");
    await expect(drawer).toBeVisible();
    const normalSheet = await drawer.evaluate(
      (element) => getComputedStyle(element).animationDuration,
    );
    expect(Number.parseFloat(normalSheet)).toBeGreaterThanOrEqual(0.14);
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    const scrim = page.locator(".sidebar-scrim");
    if (await scrim.isVisible()) {
      await page.keyboard.press("Escape");
      await expect(scrim).toBeHidden();
    }

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(page.locator(".app")).toHaveCSS("transition-property", /^(none|opacity)$/);
    await page.getByTestId("search-trigger").click();
    await expect(page.getByTestId("command-palette")).toBeVisible();
    const reduced = await page.evaluate(() => {
      const element = document.querySelector<HTMLElement>('[data-testid="command-palette"]');
      if (!element) return null;
      const style = getComputedStyle(element);
      return { duration: style.animationDuration, transform: style.transform };
    });
    expect(reduced).not.toBeNull();
    expect(Number.parseFloat(reduced?.duration ?? "1s")).toBeLessThanOrEqual(0.06);
    expect(reduced?.transform).toBe("none");
    expect(errors).toEqual([]);
  });

  test("dark surfaces step and bevel", async ({ page }) => {
    const errors = await boot(page, { theme: "dark" });
    await page.getByTestId("appearance-button").click();
    await expect(page.getByTestId("appearance-popover")).toBeVisible();
    const values = await page.evaluate(() => {
      const color = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector);
        return element ? getComputedStyle(element).backgroundColor : "";
      };
      const popover = document.querySelector<HTMLElement>('[data-testid="appearance-popover"]');
      const style = popover ? getComputedStyle(popover) : null;
      return {
        grid: color('[data-testid="grid-pane"]'),
        sidebar: color('[data-testid="sidebar"]'),
        toolbar: color('[data-testid="toolbar"]'),
        elevated: color('[data-testid="appearance-popover"]'),
        borderWidth: style?.borderTopWidth ?? "",
        boxShadow: style?.boxShadow ?? "",
      };
    });
    const grid = luminance(values.grid);
    const sidebar = luminance(values.sidebar);
    const toolbar = luminance(values.toolbar);
    const elevated = luminance(values.elevated);
    expect(grid).toBeLessThan(sidebar);
    expect(sidebar).toBeLessThanOrEqual(toolbar);
    expect(toolbar).toBeLessThan(elevated);
    expect(values.borderWidth).toBe("1px");
    expect(values.boxShadow).toContain("inset");
    expect(errors).toEqual([]);
  });

  test("glass keeps chrome translucent and grids opaque", async ({ page }) => {
    const errors = await boot(page, {
      theme: "dark",
      surface: "glass",
      accent: "teal",
    });
    await setReducedTransparency(page, "no-preference");
    const readGlass = () =>
      page.evaluate(() => {
        const sidebar = document.querySelector<HTMLElement>('[data-testid="sidebar"]');
        const grid = document.querySelector<HTMLElement>('[data-testid="grid-pane"]');
        const header = document.querySelector<HTMLElement>('[data-testid="grid-header"]');
        return {
          sidebarFilter: sidebar ? getComputedStyle(sidebar).backdropFilter : "",
          sidebarBlur: sidebar
            ? getComputedStyle(sidebar).getPropertyValue("--glass-blur").trim()
            : "",
          sidebarBg: sidebar ? getComputedStyle(sidebar).backgroundColor : "",
          gridBg: grid ? getComputedStyle(grid).backgroundColor : "",
          headerBg: header ? getComputedStyle(header).backgroundColor : "",
        };
      });

    const readPopover = () =>
      page.evaluate(() => {
        const element = document.querySelector<HTMLElement>('[data-testid="appearance-popover"]');
        if (!element) return null;
        const style = getComputedStyle(element);
        return {
          background: style.backgroundColor,
          border: style.borderTopColor,
          bevel: style.boxShadow,
        };
      });

    const darkGlass = await readGlass();
    expectGlassBlurToken(darkGlass.sidebarBlur);
    expectGlassBackdrop(darkGlass.sidebarFilter);
    expect(alphaOf(darkGlass.sidebarBg)).toBeLessThan(1);
    expect(alphaOf(darkGlass.gridBg)).toBeGreaterThanOrEqual(0.96);
    expect(alphaOf(darkGlass.headerBg)).toBeGreaterThanOrEqual(0.96);

    await page.getByTestId("appearance-button").click();
    const popover = page.getByTestId("appearance-popover");
    await popover.locator('[data-accent-option="rose"]').click();
    expect(await page.locator("html").getAttribute("data-accent")).toBe("rose");

    await popover.getByRole("button", { name: "Light", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(page.locator("html")).toHaveAttribute("data-surface", "glass");
    const lightGlass = await readGlass();
    expectGlassBlurToken(lightGlass.sidebarBlur);
    expectGlassBackdrop(lightGlass.sidebarFilter);
    expect(alphaOf(lightGlass.sidebarBg)).toBeLessThan(1);
    expect(alphaOf(lightGlass.gridBg)).toBeGreaterThanOrEqual(0.96);
    await popover.locator('[data-accent-option="orange"]').click();
    expect(await page.locator("html").getAttribute("data-accent")).toBe("orange");

    await page.evaluate(() => {
      document.documentElement.dataset["native"] = "true";
    });
    await expect(async () => {
      const nativeLight = await readGlass();
      const nativeLightPopover = await readPopover();
      expectGlassBlurToken(nativeLight.sidebarBlur);
      expectGlassBackdrop(nativeLight.sidebarFilter);
      expect(alphaOf(nativeLight.sidebarBg)).toBeGreaterThan(0.2);
      expect(alphaOf(nativeLight.sidebarBg)).toBeLessThan(0.6);
      expect(alphaOf(nativeLight.gridBg)).toBeGreaterThanOrEqual(0.96);
      expect(nativeLightPopover).not.toBeNull();
      expect(alphaOf(nativeLightPopover?.background ?? "")).toBeGreaterThan(0.5);
      expect(alphaOf(nativeLightPopover?.background ?? "")).toBeLessThan(0.75);
      expect(alphaOf(nativeLightPopover?.border ?? "")).toBeGreaterThan(0.4);
      expect(nativeLightPopover?.bevel).toContain("inset");
    }).toPass({ timeout: 6_000 });

    await popover.getByRole("button", { name: "Dark", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(async () => {
      const nativeDark = await readGlass();
      const nativeDarkPopover = await readPopover();
      expect(alphaOf(nativeDark.sidebarBg)).toBeGreaterThan(0.3);
      expect(alphaOf(nativeDark.sidebarBg)).toBeLessThan(0.5);
      expect(alphaOf(nativeDark.gridBg)).toBeGreaterThanOrEqual(0.96);
      expect(alphaOf(nativeDarkPopover?.background ?? "")).toBeGreaterThan(0.5);
      expect(alphaOf(nativeDarkPopover?.background ?? "")).toBeLessThan(0.75);
      expect(alphaOf(nativeDarkPopover?.border ?? "")).toBeLessThan(0.25);
    }).toPass({ timeout: 6_000 });

    await setReducedTransparency(page, "reduce");
    await expect.poll(async () => (await readGlass()).sidebarBlur).toBe("none");
    await expect.poll(async () => (await readGlass()).sidebarFilter).toBe("none");
    await setReducedTransparency(page, "no-preference");
    await expect.poll(async () => (await readGlass()).sidebarBlur).toContain("blur(28px)");
    await expect
      .poll(async () => (await readGlass()).sidebarFilter)
      .toMatch(/^blur\((?:28|0)px\) saturate\((?:2|1)\)$/);

    await assertViewport(page);
    expect(errors).toEqual([]);
  });

  test("accent hex follows the resolved theme", async ({ page }) => {
    const errors = await boot(page);
    await page.getByTestId("appearance-button").click();
    const popover = page.getByTestId("appearance-popover");
    const hex = page.getByTestId("accent-hex");
    await expect(hex).toHaveValue("#0066cc");
    await popover.getByRole("button", { name: "Dark", exact: true }).click();
    await expect(hex).toHaveValue("#148aff");
    await popover.getByRole("button", { name: "Light", exact: true }).click();
    await expect(hex).toHaveValue("#0066cc");
    await popover.locator('[data-accent-option="rose"]').click();
    await expect(hex).toHaveValue("#be123c");
    await popover.getByRole("button", { name: "Dark", exact: true }).click();
    await expect(hex).toHaveValue("#ff375f");
    await hex.fill("#123456");
    await hex.press("Enter");
    await popover.getByRole("button", { name: "Light", exact: true }).click();
    await expect(hex).toHaveValue("#123456");
    expect(errors).toEqual([]);
  });

  test("appearance controls persist", async ({ page }) => {
    const errors = await boot(page, { seed: false, theme: "system" });
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    await page.getByTestId("appearance-button").click();
    const popover = page.getByTestId("appearance-popover");
    for (const id of ["blue", "graphite", "indigo", "teal", "green", "orange", "rose"]) {
      await popover.locator(`[data-accent-option="${id}"]`).click();
      const pair = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        return {
          accent: style.getPropertyValue("--accent").trim(),
          foreground: style.getPropertyValue("--accent-on-solid").trim(),
        };
      });
      expect(contrastHex(pair.accent, pair.foreground), `${id} contrast`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
    await popover.getByRole("button", { name: "Dark", exact: true }).click();
    await popover.getByRole("button", { name: "Glass", exact: true }).click();
    await popover.locator('[data-accent-option="rose"]').click();
    const hex = page.getByTestId("accent-hex");
    await hex.fill("#123456");
    await hex.press("Enter");
    await popover.getByRole("button", { name: "Comfortable", exact: true }).click();
    await page.keyboard.press("Escape");

    const root = page.locator("html");
    await expect(root).toHaveAttribute("data-theme", "dark");
    await expect(root).toHaveAttribute("data-surface", "glass");
    await expect(root).toHaveAttribute("data-accent", "custom");
    await expect(root).toHaveAttribute("data-density", "comfortable");
    const pair = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return {
        accent: style.getPropertyValue("--accent").trim(),
        foreground: style.getPropertyValue("--accent-on-solid").trim(),
      };
    });
    expect(pair.accent.toLowerCase()).toBe("#123456");
    expect(contrastHex(pair.accent, pair.foreground)).toBeGreaterThanOrEqual(4.5);

    await page.reload();
    await expect(page.getByTestId("grid-pane")).toBeVisible();
    await expect(root).toHaveAttribute("data-theme", "dark");
    await expect(root).toHaveAttribute("data-surface", "glass");
    await expect(root).toHaveAttribute("data-accent", "custom");
    await expect(root).toHaveAttribute("data-density", "comfortable");
    const stored = await page.evaluate(() =>
      window.localStorage.getItem("slabbase.appearance.v1"),
    );
    expect(stored).toContain('"version":1');
    expect(errors).toEqual([]);
  });

  test("native chrome reserves traffic lights", async ({ page }) => {
    const errors = await boot(page, { tauri: true });
    const viewport = page.viewportSize();
    if (!viewport) throw new Error("missing viewport");
    await expect(page.locator("html")).toHaveAttribute("data-native", "true");
    const sidebarHeaderPadding = await page
      .locator(".sidebar-header")
      .evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingLeft));
    expect(sidebarHeaderPadding).toBeGreaterThanOrEqual(70);

    if (viewport.width >= 1080) {
      await page.getByTestId("sidebar-header-toggle").click();
      await expect(page.getByTestId("sidebar")).toBeHidden();
      await expect(page.getByTestId("toolbar")).toHaveClass(/traffic-space/);
      await expect
        .poll(() =>
          page
            .getByTestId("toolbar")
            .evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingLeft)),
        )
        .toBeGreaterThanOrEqual(70);
      const switcher = await getRect(page, '[data-testid="workspace-switcher"]');
      expect(switcher.left).toBeGreaterThanOrEqual(12);
    } else {
      const toolbarPadding = await page
        .getByTestId("toolbar")
        .evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingLeft));
      expect(toolbarPadding).toBeGreaterThanOrEqual(70);
      await page.getByTestId("sidebar-toggle").click();
      const headerPadding = await page
        .locator(".sidebar-header")
        .evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingLeft));
      expect(headerPadding).toBeGreaterThanOrEqual(70);
    }
    expect(errors).toEqual([]);
  });

  test("overlay behavior follows viewport budgets", async ({ page }) => {
    const errors = await boot(page);
    const viewport = page.viewportSize();
    if (!viewport) throw new Error("missing viewport");

    if (viewport.width < 1080) {
      const sidebar = page.getByTestId("sidebar");
      const closed = await sidebar.boundingBox();
      expect(closed?.x ?? 0).toBeLessThan(0);
      await page.getByTestId("sidebar-toggle").click();
      await page.waitForFunction(() => {
        const node = document.querySelector<HTMLElement>('[data-testid="sidebar"]');
        return node ? node.getBoundingClientRect().x >= 0 : false;
      });
      const open = await sidebar.boundingBox();
      expect(open?.x).toBe(0);
      expect(open?.width).toBe(240);
      await assertViewport(page);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => {
        const node = document.querySelector<HTMLElement>('[data-testid="sidebar"]');
        return node ? node.getBoundingClientRect().x < 0 : true;
      });

      const opener = page.getByTestId("sidebar-toggle");
      await opener.click();
      const close = page.getByTestId("sidebar-header-toggle");
      await close.focus();
      await expect(close).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(sidebar).toHaveAttribute("aria-hidden", "true");
      await expect(opener).toBeFocused();
    } else {
      const sidebar = page.getByTestId("sidebar");
      await expect(sidebar).toBeVisible();
      await page.getByTestId("sidebar-header-toggle").click();
      await expect(sidebar).toBeHidden();
      await page.getByTestId("sidebar-toggle").click();
      await expect(sidebar).toBeVisible();
    }

    await page.locator('[data-testid="grid-row"]').first().click();
    await expect(page.getByTestId("inspector")).toBeVisible();
    const inspector = await page.evaluate(() => {
      const element = document.querySelector<HTMLElement>('[data-testid="inspector"]');
      const grid = document.querySelector<HTMLElement>('[data-testid="grid-pane"]');
      if (!element || !grid) return null;
      const style = getComputedStyle(element);
      const gridRect = grid.getBoundingClientRect();
      return {
        position: style.position,
        top: element.getBoundingClientRect().top,
        bottom: element.getBoundingClientRect().bottom,
        width: element.getBoundingClientRect().width,
        gridWidth: gridRect.width,
      };
    });
    expect(inspector).not.toBeNull();
    expect(inspector?.gridWidth ?? 0).toBeGreaterThanOrEqual(480);
    if (viewport.width < 1200) {
      expect(inspector?.position).toBe("fixed");
      expect(inspector?.top).toBe(48);
      expect(inspector?.bottom).toBe(viewport.height - 26);
      expect(inspector?.width ?? 0).toBeLessThanOrEqual(420);
    } else {
      expect(inspector?.position).toBe("static");
      expect(inspector?.width).toBe(360);
    }
    expect(errors).toEqual([]);
  });

  test("scroll edges and overscroll stay contained", async ({ page }) => {
    const errors = await boot(page);
    await page.setViewportSize({ width: 1280, height: 360 });
    await page.waitForFunction(() => {
      const node = document.querySelector<HTMLElement>('[data-testid="sidebar"]');
      return Boolean(node && node.getBoundingClientRect().x >= 0);
    });
    await selectTable(page, "Line Items");
    const scroll = page.getByTestId("grid-scroll");
    const header = page.getByTestId("grid-header");
    expect(await header.evaluate((element) => getComputedStyle(element).boxShadow)).toBe(
      "none",
    );
    await scroll.evaluate((element) => {
      element.scrollTop = 60;
    });
    await expect
      .poll(() => header.evaluate((element) => getComputedStyle(element).boxShadow))
      .not.toBe("none");
    await scroll.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect
      .poll(() => header.evaluate((element) => getComputedStyle(element).boxShadow))
      .toBe("none");
    const overscroll = await scroll.evaluate(
      (element) => getComputedStyle(element).overscrollBehaviorY,
    );
    expect(overscroll).toBe("contain");
    expect(errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// v1.0 release hardening: wide content, rapid interaction, destructive recovery,
// keyboard-only operation, internationalization, accessibility, zoom, and
// air-gapped boot.
// ---------------------------------------------------------------------------

async function openWideStress(page: Page): Promise<string[]> {
  const errors = await boot(page, { fixture: "stress" });
  await expect(page.getByTestId("grid-pane")).toBeVisible();
  await expect(page.locator(".grid-head-cell.column-header")).toHaveCount(20);
  return errors;
}

test.describe("release hardening", () => {
  test("wide table and long values stay inside the grid viewport", async ({ page }) => {
    const errors = await openWideStress(page);
    const metrics = await page.evaluate(() => {
      const grid = document.querySelector<HTMLElement>('[data-testid="grid-scroll"]');
      return {
        scrollWidth: grid?.scrollWidth ?? 0,
        clientWidth: grid?.clientWidth ?? 0,
        docWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });
    expect(metrics.scrollWidth).toBeGreaterThan(metrics.clientWidth + 500);
    expect(metrics.docWidth).toBeLessThanOrEqual(metrics.innerWidth);

    const title = await page
      .locator('.grid-cell[data-column="Column 01"] .cell-text')
      .first()
      .getAttribute("title");
    expect((title ?? "").length).toBeGreaterThan(500);
    const dir = await page
      .locator('.grid-cell[data-column="Column 01"] .cell-text')
      .first()
      .getAttribute("dir");
    expect(dir).toBe("auto");

    await assertChromeContainment(page);
    await assertViewport(page);

    await page.locator('[data-testid="grid-scroll"]').evaluate((node) => {
      node.scrollTop = 380;
      node.scrollLeft = 900;
    });
    const sticky = await page.evaluate(() => {
      const viewport = document
        .querySelector<HTMLElement>('[data-testid="grid-scroll"]')
        ?.getBoundingClientRect();
      const header = document.querySelector<HTMLElement>(".grid-header")?.getBoundingClientRect();
      return { viewportTop: viewport?.top ?? 0, headerTop: header?.top ?? 0 };
    });
    expect(Math.abs(sticky.headerTop - sticky.viewportTop)).toBeLessThanOrEqual(1);

    await page.locator('[data-testid="grid-row"]').first().click();
    await expect(page.getByTestId("inspector")).toBeVisible();
    await assertChromeContainment(page);
    await assertViewport(page);
    expect(errors).toEqual([]);
  });

  test("rapid density, surface, theme, and inspector bursts keep scroll stable", async ({ page }) => {
    const errors = await openWideStress(page);
    await page.locator('[data-testid="grid-row"]').first().click();
    await expect(page.getByTestId("inspector")).toBeVisible();
    const grid = page.getByTestId("grid-scroll");

    for (let cycle = 0; cycle < 4; cycle += 1) {
      if (await page.getByTestId("appearance-popover").isVisible()) {
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("appearance-popover")).toBeHidden();
      }
      await page.getByTestId("appearance-button").click();
      await expect(page.getByTestId("appearance-popover")).toBeVisible();
      const density = DENSITY_LABEL[(["compact", "default", "comfortable"] as const)[cycle % 3]!];
      await page
        .getByTestId("appearance-popover")
        .getByRole("button", { name: density, exact: true })
        .click();
      await page
        .getByTestId("appearance-popover")
        .getByRole("group", { name: "Surface" })
        .getByRole("button", { name: cycle % 2 === 0 ? "Glass" : "Solid", exact: true })
        .click();
      await page
        .getByTestId("appearance-popover")
        .getByRole("group", { name: "Theme" })
        .getByRole("button", { name: cycle % 2 === 0 ? "Dark" : "Light", exact: true })
        .click();
      await grid.evaluate((node, value) => {
        node.scrollTop = value;
      }, 120 + cycle * 40);
      await page.getByTestId("inspector-toggle").click();
      await page.getByTestId("inspector-toggle").click();
      await expect(page.getByTestId("inspector")).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("appearance-popover")).toBeHidden();

    const state = await page.evaluate(() => {
      const density = document.documentElement.dataset["density"];
      const rows = Array.from(document.querySelectorAll<HTMLElement>(".grid-row")).map(
        (row) => row.getBoundingClientRect().height,
      );
      const scroll = document.querySelector<HTMLElement>('[data-testid="grid-scroll"]');
      return {
        density,
        rows,
        scrollTop: scroll?.scrollTop ?? 0,
      };
    });
    const expected = DENSITY_HEIGHT[state.density as Density] ?? 29;
    expect(state.rows.length).toBeGreaterThan(0);
    for (const height of state.rows) expect(height).toBe(expected);
    expect(state.scrollTop).toBeGreaterThan(0);
    await assertLayout(page);
    expect(errors).toEqual([]);
  });

  test("portal rows keep density alignment during rapid appearance changes", async ({ page }) => {
    const errors = await boot(page);
    await selectTable(page, "Invoices");
    await openInspector(page);
    await expect(page.getByTestId("portal-scroll")).toBeVisible();
    await page.locator(".record-scroll").evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    for (const density of ["compact", "comfortable", "default"] as const) {
      if (await page.getByTestId("appearance-popover").isVisible()) {
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("appearance-popover")).toBeHidden();
      }
      await page.getByTestId("appearance-button").click();
      await page.getByTestId("appearance-popover").getByRole("button", {
        name: DENSITY_LABEL[density],
        exact: true,
      }).click();
      await page.waitForFunction(
        (expected) =>
          Array.from(document.querySelectorAll<HTMLElement>(".portal-grid-row")).every(
            (row) => Math.abs(row.getBoundingClientRect().height - expected) < 0.5,
          ),
        DENSITY_HEIGHT[density],
      );
      const geometry = await page.evaluate(() => ({
        css: getComputedStyle(document.documentElement).getPropertyValue("--row-h").trim(),
        rows: Array.from(document.querySelectorAll<HTMLElement>(".portal-grid-row")).map(
          (row) => row.getBoundingClientRect().height,
        ),
        spacer: document.querySelector<HTMLElement>(".portal-spacer")?.getBoundingClientRect()
          .height ?? 0,
      }));
      expect(geometry.css).toBe(`${DENSITY_HEIGHT[density]}px`);
      for (const height of geometry.rows) expect(height).toBe(DENSITY_HEIGHT[density]);
      expect(geometry.spacer).toBeGreaterThanOrEqual(
        geometry.rows.length * DENSITY_HEIGHT[density] - 1,
      );
    }
    await page.keyboard.press("Escape");
    expect(errors).toEqual([]);
  });

  test("dropping a formula column reports an inline error and keeps state", async ({ page }) => {
    const errors = await boot(page);
    await selectSidebarItem(page, "Relations & Schema");
    await expect(page.locator(".schema-view")).toBeVisible();
    await page.locator(".schema-node").filter({ hasText: "Invoices" }).click();
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Delete column Tax Rate" }).click();
    const problem = page.getByTestId("schema-error");
    await expect(problem).toBeVisible();
    await expect(problem).toContainText("referenced by formula");
    await expect(page.getByLabel("Rename Tax Rate")).toBeVisible();
    await expect(page.locator(".manage-row")).toHaveCount(
      await page.locator(".manage-row").count(),
    );
    await expect(page.getByTestId("status-bar")).toContainText("4 tables");
    expect(errors).toEqual([]);
  });

  test("relation-protected table drop, relation drop, and undo restore everything", async ({ page }) => {
    const errors = await boot(page);
    await selectSidebarItem(page, "Relations & Schema");
    await page.locator(".schema-node").filter({ hasText: "Line Items" }).click();
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: /Delete Table/ }).click();
    await expect(page.getByTestId("schema-error")).toContainText("used by relation");
    await expect(page.locator(".manage-row").first()).toBeVisible();

    const relationRow = page.locator(".manage-relation-row").filter({ hasText: "Invoice Lines" });
    page.once("dialog", (dialog) => void dialog.accept());
    await relationRow
      .getByRole("button", { name: "Delete relation Invoice Lines" })
      .click();
    await expect(page.getByTestId("schema-error")).toBeHidden();

    // The relation is now gone; deleting the table succeeds.
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: /Delete Table/ }).click();
    await expect(page.getByTestId("sidebar")).not.toContainText("Line Items");

    await page.keyboard.press("Meta+z");
    await expect(page.getByTestId("toast")).toContainText(/Undid change|Undone/);
    await expect(page.getByTestId("sidebar")).toContainText("Line Items");
    await page.keyboard.press("Meta+z");
    await expect(page.locator(".manage-relation-row").filter({ hasText: "Invoice Lines" })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("every overlay returns focus to its opener after Escape", async ({ page }) => {
    const errors = await boot(page);

    const schemaOpener = page.getByRole("button", { name: "+ Column" });
    await schemaOpener.click();
    await expect(page.getByTestId("schema-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("schema-dialog")).toBeHidden();
    await expect
      .poll(() => schemaOpener.evaluate((node) => node === document.activeElement))
      .toBe(true);

    const importOpener = page.getByRole("button", { name: "Import" });
    await importOpener.click();
    await expect(page.getByTestId("import-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("import-dialog")).toBeHidden();
    await expect
      .poll(() => importOpener.evaluate((node) => node === document.activeElement))
      .toBe(true);

    const printOpener = page.getByRole("button", { name: "Print or Export PDF" });
    await printOpener.click();
    await expect(page.getByTestId("print-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("print-dialog")).toBeHidden();
    await expect
      .poll(() => printOpener.evaluate((node) => node === document.activeElement))
      .toBe(true);

    const appearanceOpener = page.getByTestId("appearance-button");
    await appearanceOpener.click();
    await expect(page.getByTestId("appearance-popover")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("appearance-popover")).toBeHidden();
    await expect
      .poll(() => appearanceOpener.evaluate((node) => node === document.activeElement))
      .toBe(true);

    const searchOpener = page.getByTestId("search-trigger");
    await searchOpener.click();
    await expect(page.getByTestId("command-palette")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("command-palette")).toBeHidden();
    await expect
      .poll(() => searchOpener.evaluate((node) => node === document.activeElement))
      .toBe(true);

    await ensureSidebar(page);
    const auditOpener = page
      .getByTestId("sidebar")
      .getByRole("button", { name: /Audit Log/ });
    await auditOpener.click();
    await expect(page.getByTestId("audit-drawer")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("audit-drawer")).toBeHidden();
    await expect
      .poll(() => auditOpener.evaluate((node) => node === document.activeElement))
      .toBe(true);
    expect(errors).toEqual([]);
  });

  test("keyboard-only navigation, malformed search, and undo routing", async ({ page }) => {
    const errors = await boot(page);
    await page.keyboard.press("Meta+2");
    await expect(page.getByRole("tab", { name: "Form" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.keyboard.press("Meta+3");
    await expect(page.locator(".schema-view")).toBeVisible();
    await page.keyboard.press("Meta+4");
    await expect(page.getByTestId("audit-drawer")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Meta+1");
    await expect(page.getByTestId("grid-pane")).toBeVisible();

    await page.keyboard.press("Meta+k");
    const search = page.getByLabel("Search records and commands");
    await expect(search).toBeFocused();
    await search.fill('northlight* "unclosed OR AND NOT col:value ^start ()[]{}');
    await page.waitForTimeout(120);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("command-palette")).toBeHidden();

    await page.getByTestId("grid-scroll").focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    const active = page.locator(".grid-cell .field-input").first();
    await expect(active).toBeVisible();
    const before = await active.inputValue();
    // One keystroke: Chromium may split consecutive typed characters into
    // separate native undo steps on slow runners, and this test checks
    // routing, not the browser's coalescing.
    await page.keyboard.type("z");
    await expect(active).not.toHaveValue(before);
    await page.keyboard.press("Meta+z");
    await expect(active).toHaveValue(before);
    await page.keyboard.press("Escape");
    await expect(active).toBeHidden();
    await page.keyboard.press("Meta+z");
    await expect(page.getByTestId("toast")).toContainText(/Undid change|Undone/);

    if ((page.viewportSize()?.width ?? 0) >= 1080) {
      await page.keyboard.press("Meta+Alt+s");
      await expect(page.getByTestId("sidebar")).toBeHidden();
      await page.keyboard.press("Meta+Alt+s");
      await expect(page.getByTestId("sidebar")).toBeVisible();
    }
    const inspector = page.getByTestId("inspector");
    if (await inspector.isVisible()) {
      await page.keyboard.press("Meta+Alt+i");
      await expect(inspector).toBeHidden();
    }
    await page.keyboard.press("Meta+Alt+i");
    await expect(inspector).toBeVisible();
    await page.keyboard.press("Meta+Alt+i");
    await expect(inspector).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("IME composition Enter does not commit inline or inspector editors", async ({ page }) => {
    const errors = await boot(page);
    const cell = page.locator('.grid-cell[data-column="Name"]').first();
    await cell.dblclick();
    const input = cell.locator("input.field-input");
    await expect(input).toBeVisible();
    await input.evaluate((node) => {
      node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      node.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          bubbles: true,
          isComposing: true,
        }),
      );
    });
    await page.waitForTimeout(120);
    await expect(input).toBeVisible();
    await input.evaluate((node) => {
      node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });
    await page.keyboard.press("Escape");
    await expect(input).toBeHidden();

    await cell.click();
    await expect(page.getByTestId("inspector")).toBeVisible();
    const formInput = page.getByTestId("inspector").getByLabel("Name").first();
    await formInput.click();
    await formInput.evaluate((node) => {
      node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      node.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          bubbles: true,
          isComposing: true,
        }),
      );
    });
    await page.waitForTimeout(120);
    await expect(formInput).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("mixed RTL and LTR text round-trips without clipping", async ({ page }) => {
    const errors = await boot(page);
    const cell = page.locator('.grid-cell[data-column="Name"]').first();
    await cell.dblclick();
    const input = cell.locator("input.field-input");
    await expect(input).toHaveAttribute("dir", "auto");
    const value = "مرحبا Northlight +1 415 555 0134";
    await input.fill(value);
    await page.keyboard.press("Enter");
    await expect(cell.locator(".cell-text")).toHaveText(value);
    await expect(cell.locator(".cell-text")).toHaveAttribute("dir", "auto");
    await assertLayout(page);
    expect(errors).toEqual([]);
  });

  test("ultra-wide forms stay readable while grids use full width (@superwide)", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width < 2560, "wide breakpoint only");
    const errors = await boot(page, { fixture: "stress" });
    await selectSidebarItem(page, "Relations & Schema");
    await expect(page.locator(".schema-view")).toBeVisible();
    const manage = await getRect(page, ".manage");
    expect(manage.width).toBeLessThanOrEqual(962);
    const graph = await getRect(page, ".schema-graph-pane");
    expect(graph.width).toBeGreaterThan(700);
    await page.getByRole("button", { name: "+ Table" }).click();
    const dialog = await getRect(page, '[data-testid="schema-dialog"]');
    expect(dialog.width).toBeLessThanOrEqual(722);
    await page.keyboard.press("Escape");
    if (width >= 3400) {
      await page.keyboard.press("Meta+1");
      const grid = await getRect(page, '[data-testid="grid-pane"]');
      expect(grid.width).toBeGreaterThan(width * 0.6);
    }
    await assertViewport(page);
    expect(errors).toEqual([]);
  });

  test("live resize across ultrawide and split-screen keeps panes and scrims sane", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "live resize matrix runs once");
    const errors = await boot(page);
    await openInspector(page);
    await page.getByRole("button", { name: "+ Column" }).click();
    await expect(page.getByTestId("schema-dialog")).toBeVisible();

    for (const target of [3440, 1440, 1150, 820, 3440]) {
      await page.setViewportSize({ width: target, height: 1440 });
      await page.waitForTimeout(120);
      await assertViewport(page);
      await assertChromeContainment(page);
      await page.keyboard.press("Meta+Alt+i");
      await page.keyboard.press("Meta+Alt+s");
      await page.waitForTimeout(120);
      await assertViewport(page);
    }

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("schema-dialog")).toBeHidden();
    const overlays = page.locator(".sidebar-scrim, .drawer-backdrop, .modal-backdrop");
    for (let index = 0; index < await overlays.count(); index += 1) {
      const overlay = overlays.nth(index);
      if (await overlay.isVisible()) {
        await page.keyboard.press("Escape");
      }
    }
    await expect(page.locator(".sidebar-scrim, .drawer-backdrop, .modal-backdrop")).toHaveCount(0);

    if (!(await page.getByTestId("inspector").isVisible())) {
      await page.getByTestId("inspector-toggle").click();
    }
    const inspector = await getRect(page, '[data-testid="inspector"]');
    expect(inspector.width).toBeGreaterThanOrEqual(320);
    expect(inspector.width).toBeLessThanOrEqual(480);
    expect(inspector.right).toBeLessThanOrEqual(3441);
    expect(errors).toEqual([]);
  });

  test("currency minor units render and edit without /100 assumptions", async ({ page }) => {
    const errors = await openWideStress(page);
    await selectTable(page, "Currencies");
    await expect(
      page.locator('.grid-cell[data-column="JPY"] .cell-text').first(),
    ).toHaveText("1500");
    await expect(
      page.locator('.grid-cell[data-column="USD"] .cell-text').first(),
    ).toHaveText("19.99");
    const kwd = page.locator('.grid-cell[data-column="KWD"]').first();
    await expect(kwd.locator(".cell-text")).toHaveText("1.234");
    await kwd.dblclick();
    const input = kwd.locator("input.field-input");
    await expect(input).toHaveValue("1.234");
    await input.fill("2.345");
    await page.keyboard.press("Enter");
    await expect(kwd.locator(".cell-text")).toHaveText("2.345");
    expect(errors).toEqual([]);
  });

  test("high contrast preference strengthens borders and text contrast", async ({ page }) => {
    const errors = await boot(page);
    await page.emulateMedia({ contrast: "more" });
    const tokens = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return {
        primary: style.getPropertyValue("--text-primary").trim(),
        secondary: style.getPropertyValue("--text-secondary").trim(),
        tertiary: style.getPropertyValue("--text-tertiary").trim(),
        control: style.getPropertyValue("--border-control").trim(),
        grid: style.getPropertyValue("--bg-grid-solid").trim(),
        sidebar: style.getPropertyValue("--bg-sidebar-solid").trim(),
      };
    });
    expect(contrastHex(tokens.secondary, tokens.grid)).toBeGreaterThanOrEqual(4.5);
    expect(contrastHex(tokens.tertiary, tokens.sidebar)).toBeGreaterThanOrEqual(4.5);
    const alpha = alphaOf(tokens.control);
    expect(alpha).toBeGreaterThanOrEqual(0.5);
    expect(errors).toEqual([]);
  });

  test("125% and 150% app zoom keep every chrome surface contained", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "zoom matrix runs once at the standard laptop size");
    const errors = await boot(page);
    await page.keyboard.press("Meta+=");
    await expect(page.locator("html")).toHaveAttribute("data-zoom", "125");
    await settleLayout(page);
    await assertLayout(page);
    await page.keyboard.press("Meta+=");
    await expect(page.locator("html")).toHaveAttribute("data-zoom", "150");
    await settleLayout(page);
    await assertLayout(page);
    await page.keyboard.press("Meta+0");
    await expect(page.locator("html")).toHaveAttribute("data-zoom", "100");
    await settleLayout(page);
    await assertLayout(page);
    expect(errors).toEqual([]);
  });

  test("air-gapped boot makes zero external http(s) requests", async ({ page }) => {
    const external: string[] = [];
    page.on("request", (request) => {
      const url = request.url();
      if (!url.startsWith("http://") && !url.startsWith("https://")) return;
      if (!url.startsWith("http://127.0.0.1:5199")) external.push(url);
    });
    const errors = await boot(page);
    await selectTable(page, "Invoices");
    await openInspector(page);
    await page.getByTestId("search-trigger").click();
    await page.keyboard.press("Escape");
    await selectSidebarItem(page, "Relations & Schema");
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("hidpi borders stay crisp and layout does not drift (@hidpi)", async ({ page }) => {
    const dpr = await page.evaluate(() => window.devicePixelRatio);
    test.skip(dpr !== 2, "HiDPI project only");
    const errors = await boot(page);
    const geometry = await page.evaluate(() => {
      const toolbar = document.querySelector<HTMLElement>('[data-testid="toolbar"]');
      const header = document.querySelector<HTMLElement>(".grid-header");
      const cell = document.querySelector<HTMLElement>(".grid-cell");
      return {
        toolbar: toolbar?.getBoundingClientRect().height ?? 0,
        header: header?.getBoundingClientRect().height ?? 0,
        border: cell ? getComputedStyle(cell).borderRightWidth : "",
        dpr: window.devicePixelRatio,
      };
    });
    expect(geometry.dpr).toBe(2);
    expect(geometry.toolbar).toBe(48);
    expect(geometry.header).toBe(28);
    expect(geometry.border).toBe("1px");
    await assertLayout(page);
    expect(errors).toEqual([]);
  });
});

for (const timezoneId of [
  "America/Los_Angeles",
  "UTC",
  "Asia/Kolkata",
  "Pacific/Auckland",
]) {
  test.describe(`date-only timezone ${timezoneId}`, () => {
    test.use({ timezoneId });
    test("calendar dates never shift on display or edit", async ({ page }) => {
      const width = page.viewportSize()?.width ?? 0;
      test.skip(width !== 1440, "timezone matrix runs once at the standard laptop size");
      const errors = await boot(page);
      await selectTable(page, "Projects");
      const cell = page.locator('.grid-cell[data-column="Start Date"]').first();
      const expected = await cell.locator(".cell-text").innerText();
      expect(expected).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      await cell.dblclick();
      const input = cell.locator("input.field-input");
      await expect(input).toHaveValue(expected);
      await page.keyboard.press("Escape");
      await expect(cell.locator(".cell-text")).toHaveText(expected);
      expect(errors).toEqual([]);
    });
  });
}

test.describe("systems upgrades", () => {
  test("record time-travel drawer shows diffs and restores a revision", async ({ page }) => {
    const errors = await boot(page, { fixture: "design-studio" });
    await openInspector(page);
    const toggle = page.getByTestId("record-history-toggle");
    await expect(toggle).toBeVisible();
    await toggle.click();
    const history = page.getByTestId("record-history");
    await expect(history).toBeVisible();
    await expect(history.locator(".revision").first()).toBeVisible();
    await expect(history.locator(".revision-diff").first()).toBeVisible();
    await expect(history.locator(".revision-arrow").first()).toHaveText("→");
    await history.getByRole("button", { name: "Restore" }).first().click();
    await expect(history).toBeVisible();
    await assertChromeContainment(page);
    await assertViewport(page);
    const results = await new AxeBuilder({ page })
      .include('[data-testid="inspector"]')
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    const serious = results.violations.filter(
      (violation) => violation.impact === "critical" || violation.impact === "serious",
    );
    expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("index advisor pill creates an index and refreshes quietly", async ({ page }) => {
    const errors = await openWideStress(page);
    await page.locator('.grid-head-cell.column-header[data-column="Column 01"]').click();
    const pill = page.getByTestId("index-hint");
    await expect(pill).toBeVisible();
    await expect(pill).toContainText("Full scan");
    await expect(pill).toContainText('Index "Column 01"');
    await assertChromeContainment(page);
    await assertViewport(page);
    await pill.getByRole("button", { name: /Full scan/ }).click();
    await expect(page.getByTestId("index-hint")).toHaveCount(0);
    await assertViewport(page);
    expect(errors).toEqual([]);
  });
});

test.describe("accessibility", () => {
  test("axe WCAG 2.2 AA scan finds no serious violations", async ({ page }) => {
    test.setTimeout(120_000);
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "axe matrix runs once at the standard laptop size");
    for (const theme of ["light", "dark"] as const) {
      const errors = await boot(page, { theme });
      const scan = async () => {
        await page.waitForTimeout(220);
        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze();
        const serious = results.violations.filter(
          (violation) => violation.impact === "critical" || violation.impact === "serious",
        );
        expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
      };
      await scan();
      await openInspector(page);
      await scan();
      await page.getByRole("tab", { name: "Form" }).click();
      await scan();
      await selectSidebarItem(page, "Relations & Schema");
      await scan();
      await page.getByTestId("search-trigger").click();
      await scan();
      await page.keyboard.press("Escape");
      await page.getByTestId("appearance-button").click();
      await scan();
      await page.keyboard.press("Escape");
      expect(errors).toEqual([]);
    }
  });

  test("axe WCAG 2.2 AA scan passes in a compact window @compact", async ({ page }) => {
    test.setTimeout(60_000);
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "compact axe pass runs once");
    await page.setViewportSize({ width: 390, height: 844 });
    const errors = await boot(page);
    const scan = async () => {
      await page.waitForTimeout(220);
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();
      const serious = results.violations.filter(
        (violation) => violation.impact === "critical" || violation.impact === "serious",
      );
      expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
    };

    await scan();
    await page.getByTestId("search-trigger").click();
    await scan();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Meta+2");
    await expect(page.getByTestId("compact-view-notice")).toBeVisible();
    await scan();
    await page
      .getByTestId("compact-view-notice")
      .getByRole("button", { name: "Back to Table" })
      .click();
    await page.locator('[data-testid="grid-row"]').first().click();
    await expect(page.getByTestId("inspector")).toBeVisible();
    await scan();
    expect(errors).toEqual([]);
  });
});

test.describe("async races", () => {
  test("a stale inspector read cannot replace a newer table selection", async ({ page }) => {
    const errors = await boot(page);

    // Arm the delay before the click so the Clients read (whether the focus
    // select or the 180 ms timer wins) is unambiguously the delayed one.
    await page.evaluate(() => {
      (
        window as unknown as {
          __slabFixtureDelay?: { command: string; ms: number; once?: boolean };
        }
      ).__slabFixtureDelay = { command: "read_record", ms: 2_500, once: true };
    });
    const clientsRow = page.locator('[data-testid="grid-row"]').first();
    const clientsName = (
      await clientsRow.locator('[data-column="Name"] .cell-text').innerText()
    ).trim();
    await clientsRow.click();
    await page.waitForTimeout(300);

    await selectSidebarItem(page, "Invoices");
    await expect(
      page.locator('[data-testid="grid-header"] [data-column="Number"]'),
    ).toBeVisible();

    const invoiceRow = page.locator('[data-testid="grid-row"]').first();
    const invoiceNumber = (
      await invoiceRow.locator('[data-column="Number"] .cell-text').innerText()
    ).trim();
    await invoiceRow.click();
    await expect(page.getByTestId("inspector")).toBeVisible();
    await expect(page.getByTestId("inspector").locator("h2").first()).toHaveText(
      invoiceNumber,
    );

    // The slow Clients response resolves now. It must be discarded.
    await page.waitForTimeout(2_800);
    await expect(page.getByTestId("inspector").locator("h2").first()).toHaveText(
      invoiceNumber,
    );
    await expect(page.getByTestId("inspector")).not.toContainText(clientsName);
    expect(errors).toEqual([]);
  });

  test("a delayed row select is cancelled by a table switch", async ({ page }) => {
    const errors = await boot(page);
    const time = new Date("2026-01-01T00:00:00Z");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(time.getTime() + 60_000));
    const row = page.locator('[data-testid="grid-row"][data-record-id="1"]');
    const inspector = page.getByTestId("inspector");
    await row.dispatchEvent("mousedown", { button: 0 });
    await row.dispatchEvent("click");
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(inspector).toHaveCount(0);

    // Highlight the same ID without scheduling another click. The selectedId
    // guard would let the Clients timer inspect this invoice if it survived.
    await page.getByTestId("sidebar").locator('[data-table="Invoices"]').dispatchEvent("click");
    await expect(page.getByRole("grid", { name: "Invoices records" })).toBeVisible();
    await row.dispatchEvent("mousedown", { button: 0 });
    await expect(row).toHaveAttribute("aria-selected", "true");
    await page.clock.runFor(250);
    await expect(inspector).toHaveCount(0);

    // Without a switch the same press and click must open the inspector.
    await row.dispatchEvent("mousedown", { button: 0 });
    await row.dispatchEvent("click");
    await expect(inspector).toHaveCount(0);
    await page.clock.runFor(250);
    await expect(inspector).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a delayed form save keeps the newer table view", async ({ page }) => {
    await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    await page.getByRole("textbox", { name: "Form name" }).fill("Saved Client Form");

    const save = await pauseFixtureCall(page, "saveLayout");
    await page.getByRole("button", { name: "Save Form" }).click();
    await save.started();
    await selectTable(page, "Invoices");
    const invoice = page.getByTestId("grid-row").first();
    const number = (await invoice.locator('[data-column="Number"] .cell-text').innerText()).trim();
    const heading = page.getByTestId("inspector").getByRole("heading", { name: number });
    await invoice.locator('[data-column="Number"]').click();
    await expect(heading).toBeVisible();
    await save.release();

    await expect(page.getByTestId("toast")).toContainText("Form Saved Client Form saved");
    await expect(page.getByRole("tab", { name: "Table" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("grid-header").locator('[data-column="Number"]')).toBeVisible();
    await expect(heading).toBeVisible();

    await selectTable(page, "Clients");
    await page.getByRole("tab", { name: "Form" }).click();
    await expect(page.getByRole("textbox", { name: "Form name" })).toHaveValue("Saved Client Form");
  });

  test("a delayed table rename keeps the newer table and record selection", async ({ page }) => {
    await boot(page);
    await selectTable(page, "Invoices");
    await page.getByRole("tab", { name: "Schema" }).click();
    await page.getByRole("textbox", { name: "Table name" }).fill("Billing");

    const metadata = await pauseFixtureCall(page, "getSchema");
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    await metadata.started();
    await selectTable(page, "Clients");
    const inspector = page.getByTestId("inspector");
    await page.getByTestId("grid-row").filter({ hasText: "Northlight Studio" }).click();
    await expect(inspector.getByRole("heading", { name: "Northlight Studio" })).toBeVisible();
    await metadata.release();

    await expect(page.getByTestId("toast")).toContainText("Table renamed to Billing");
    await expect(inspector.getByRole("heading", { name: "Northlight Studio" })).toBeVisible();
    await expect(page.getByTestId("grid-header").locator('[data-column="Name"]')).toBeVisible();
    await selectTable(page, "Billing");
    await expect(page.getByTestId("grid-header").locator('[data-column="Number"]')).toBeVisible();
  });

  test("a rename keeps the active table under its new name", async ({ page }) => {
    await boot(page);
    await selectTable(page, "Invoices");
    await page.getByRole("tab", { name: "Schema" }).click();
    await page.getByRole("textbox", { name: "Table name" }).fill("Billing");
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    await expect(page.getByTestId("toast")).toContainText("Table renamed to Billing");

    await page.getByRole("tab", { name: "Table" }).click();
    await expect(page.getByTestId("sidebar").locator('[data-table="Billing"]')).toHaveClass(/active/);
    await expect(page.getByTestId("grid-header").locator('[data-column="Number"]')).toBeVisible();
  });
});

test.describe("form studio state", () => {
  for (const table of ["Clients", "Line Items"]) {
    test(`the first form save keeps later ${table} edits`, async ({ page }) => {
      await boot(page);
      if (table !== "Clients") await selectTable(page, table);
      await page.getByRole("tab", { name: "Form" }).click();
      await page.getByRole("button", {
        name: table === "Clients" ? "New Form" : "Create Form",
        exact: true,
      }).click();
      const name = page.getByRole("textbox", { name: "Form name" });
      const layout = page.getByRole("combobox", { name: "Form layout" });
      const item = page.locator(".studio-item").first();
      const saveButton = page.getByRole("button", { name: "Save Form", exact: true });
      await name.fill("Draft snapshot");
      await expect(layout).toHaveValue("");

      const save = await pauseFixtureCall(page, "saveLayout");
      await saveButton.click();
      await save.started();
      await name.fill("Later draft edits");
      await item.click();
      const y = page.getByLabel("Y", { exact: true });
      await y.fill("1");
      await save.release();

      await expect(page.getByTestId("toast")).toContainText("Form Draft snapshot saved");
      await expect(layout).not.toHaveValue("");
      const savedId = await layout.inputValue();
      await expect(name).toHaveValue("Later draft edits");
      await expect(y).toHaveValue("1");
      await saveButton.click();
      await expect(page.getByTestId("toast")).toContainText("Form Later draft edits saved");
      await expect(layout).toHaveValue(savedId);
      await expect(layout.getByRole("option", { name: "Draft snapshot" })).toHaveCount(0);
      await page.getByRole("tab", { name: "Table" }).click();
      await page.getByRole("tab", { name: "Form" }).click();
      await expect(name).toHaveValue("Later draft edits");
      await item.click();
      await expect(y).toHaveValue("1");
    });
  }

  test("a delayed form save keeps the newer form selection on the same table", async ({ page }) => {
    await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const name = page.getByRole("textbox", { name: "Form name" });
    const layout = page.getByRole("combobox", { name: "Form layout" });
    const saveButton = page.getByRole("button", { name: "Save Form", exact: true });
    await page.getByRole("button", { name: "New Form", exact: true }).click();
    await name.fill("Second client form");
    await saveButton.click();
    await expect(page.getByTestId("toast")).toContainText("Form Second client form saved");
    await expect(layout).not.toHaveValue("");
    const secondId = await layout.inputValue();
    await layout.selectOption({ label: "Client Record" });
    await name.fill("Saved first form edits");

    const save = await pauseFixtureCall(page, "saveLayout");
    await saveButton.click();
    await save.started();
    await layout.selectOption(secondId);
    await expect(name).toHaveValue("Second client form");
    await name.fill("Unsaved second form edits");
    const item = page.locator(".studio-item").first();
    await item.click();
    const y = page.getByLabel("Y", { exact: true });
    await y.fill("3");
    await save.release();

    await expect(page.getByTestId("toast")).toContainText("Form Saved first form edits saved");
    await expect(layout).toHaveValue(secondId);
    await expect(name).toHaveValue("Unsaved second form edits");
    await expect(y).toHaveValue("3");
    await layout.selectOption({ label: "Saved first form edits" });
    await expect(name).toHaveValue("Saved first form edits");
  });

  test("canvas items support keyboard selection and visible focus", async ({ page }) => {
    await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const canvas = page.locator(".canvas");
    const inspector = page.getByRole("complementary", { name: "Form item inspector" });
    await page.getByRole("button", { name: /^Portal\b/ }).focus();
    await page.keyboard.press("Tab");
    const section = canvas.getByRole("button", { name: "Contact", exact: true });
    await expect(section).toBeFocused();
    await expect(section).toHaveCSS("outline-width", "2px");
    await expect(section).toHaveCSS("outline-offset", "-2px");
    await page.keyboard.press("Enter");
    await expect(inspector.getByLabel("Title")).toHaveValue("Contact");
    await page.keyboard.press("Tab");
    await expect(canvas.getByRole("button", { name: /^Name\b/ })).toBeFocused();
    await page.keyboard.press("Space");
    await expect(inspector.getByLabel("Column")).toHaveValue("Name");
  });

  test("the snap preview matches palette drops and canvas moves at the right edge", async ({ page }) => {
    await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const palette = page.getByRole("complementary", { name: "Form elements" });
    const canvas = page.locator(".canvas");
    const preview = canvas.locator(".snap-preview");
    const label = canvas.locator(".studio-item").filter({ hasText: /^Label$/ });
    const section = canvas.locator(".studio-item").filter({ hasText: /^Section$/ });

    for (const [source, item, offsetY, left, width, height] of [
      [palette.getByRole("button", { name: /^Label\b/ }), label, 45, "50%", "50%", "56px"],
      [palette.getByRole("button", { name: /^Section\b/ }), section, 105, "0%", "100%", "26px"],
      [section, section, 165, "0%", "100%", "26px"],
    ] as const) {
      const canvasBox = await canvas.boundingBox();
      if (!canvasBox) throw new Error("The form canvas has no box");
      const position = { clientX: canvasBox.x + canvasBox.width - 6, clientY: canvasBox.y + offsetY };
      const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
      // The native data store prevents reading the payload before drop.
      const protectedTransfer = await page.evaluateHandle(() => new DataTransfer());
      await source.dispatchEvent("dragstart", { dataTransfer });
      await canvas.dispatchEvent("dragover", { ...position, dataTransfer: protectedTransfer });
      const style = new RegExp(`left: ${left};.*width: ${width}; height: ${height};`);
      await expect(preview).toHaveAttribute("style", style);
      const box = await preview.boundingBox();
      await canvas.dispatchEvent("drop", { ...position, dataTransfer });

      await expect(preview).toHaveCount(0);
      await expect(item).toHaveAttribute("style", style);
      expect(await item.boundingBox()).toEqual(box);
    }
  });

  test("changing the portal relation uses columns from the new child table", async ({ page }) => {
    await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const portal = page.locator(".studio-portal").filter({ hasText: "Client Projects" });
    await expect(portal.locator(".portal-preview-cell")).toHaveText(["Name", "Status", "Due Date"]);
    await portal.click();
    await page.getByRole("combobox", { name: "Relation", exact: true }).selectOption("Client Invoices");
    const changedPortal = page.locator(".studio-portal").filter({ hasText: "Client Invoices" });
    await expect(changedPortal.locator(".portal-preview-cell")).toHaveText([
      "Number", "Client", "Project", "Issued", "Due",
    ]);
    await page.getByRole("button", { name: "Save Form" }).click();
    await expect(page.getByTestId("toast")).toContainText("Form Client Record saved");
  });

  test("the form inspector accepts vertical grid values above 40", async ({ page }) => {
    await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const item = page.locator(".studio-item").first();
    await item.click();
    const y = page.getByLabel("Y", { exact: true });
    const h = page.getByLabel("H", { exact: true });
    await y.fill("41");
    await h.fill("45");
    await expect(y).toHaveValue("41");
    await expect(h).toHaveValue("45");
    await expect(item).toHaveCSS("top", "1230px");
    await expect(item).toHaveCSS("height", "1346px");
    await y.fill("65536");
    await h.fill("65536");
    await expect(y).toHaveValue("65535");
    await expect(h).toHaveValue("65535");
  });

  test("form palette items support keyboard activation and pointer dragging", async ({ page, browserName }) => {
    // macOS WebKit uses Option-Tab to include buttons in its default focus cycle.
    const nextControl = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const palette = page.getByRole("complementary", { name: "Form elements" });
    const canvas = page.locator(".canvas");
    const field = canvas.locator(".studio-field").filter({ hasText: /^Name/ });
    await field.click();
    await page.getByRole("button", { name: "Remove Item" }).click();
    await expect(field).toHaveCount(0);

    await page.getByRole("button", { name: "Save Form" }).focus();
    await page.keyboard.press(nextControl);
    await expect(palette.getByRole("button", { name: /^Name\b/ })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(field).toHaveCount(1);

    const section = palette.getByRole("button", { name: /^Section\b/ });
    await page.getByRole("button", { name: "Save Form" }).focus();
    await page.keyboard.press(nextControl);
    await expect(section).toBeFocused();
    await expect(section).toHaveCSS("outline-width", "2px");
    await page.keyboard.press("Space");
    await expect(canvas.locator(".studio-section").getByText("Section", { exact: true })).toHaveCount(1);

    const relation = palette.getByRole("combobox", { name: "Child relation" });
    await relation.selectOption("Client Invoices");
    await relation.focus();
    await page.keyboard.press(nextControl);
    await expect(palette.getByRole("button", { name: /^Portal\b/ })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(canvas.locator(".studio-portal").getByText("Client Invoices")).toHaveCount(1);

    await palette.getByRole("button", { name: /^Label\b/ }).dragTo(canvas, {
      targetPosition: { x: 40, y: 40 },
    });
    await expect(canvas.locator(".studio-label").getByText("Label")).toHaveCount(1);

    await selectTable(page, "Line Items");
    await page.getByRole("tab", { name: "Form" }).click();
    await page.getByRole("button", { name: "Create Form" }).click();
    await expect(palette.getByRole("button", { name: /^Portal\b/ })).toBeDisabled();
  });

  test("unsaved item edits survive a schema refresh", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "form inspector survival runs once at the laptop size");
    const errors = await boot(page);
    // Give the workspace its own undo entry before editing the form.
    const cell = page.locator('.grid-cell[data-column="Name"]').first();
    await cell.dblclick();
    const inline = cell.locator("input.field-input");
    await inline.fill("Northlight Edited");
    await page.keyboard.press("Enter");
    await expect(cell.locator(".cell-text")).toHaveText("Northlight Edited");

    await page.getByRole("tab", { name: "Form" }).click();
    await expect(page.locator(".studio")).toBeVisible();

    const item = page.locator(".studio-item").first();
    await item.click();
    const y = page.locator(".inspector-grid input").nth(1);
    await expect(y).toBeVisible();
    await y.fill("5");
    await expect(y).toHaveValue("5");

    // Canvas undo is local. A workspace refresh must also preserve this draft.
    await item.click();
    await page.keyboard.press("Meta+z");
    await expect(y).toHaveValue("0");
    await page.keyboard.press("Meta+Shift+z");
    await expect(y).toHaveValue("5");
    await page.evaluate(async () => {
      const { useStore } = await import("/src/store.ts");
      await useStore.getState().refreshAfterImport();
    });
    await expect(page.locator(".inspector-grid input").nth(1)).toHaveValue("5");
    await expect(page.locator(".studio-item.selected")).toHaveCount(1);
    expect(errors).toEqual([]);
  });
});

test.describe("inspector state", () => {
  for (const action of ["undo", "redo"] as const) {
    test(`${action} closes the inspector when its selected record is removed`, async ({ page }) => {
      await boot(page);
      const name = "Temporary Client";
      await createNamedRecord(page, name);
      const inspector = page.getByTestId("inspector");
      const row = page.getByTestId("grid-row").filter({ hasText: name });

      if (action === "redo") {
        page.once("dialog", (dialog) => void dialog.accept());
        await inspector.getByRole("button", { name: "Delete record" }).click();
        await expect(page.getByTestId("toast")).toContainText("Record deleted");
        await runHistoryAction(page, "undo");
        await expect(page.getByTestId("toast")).toContainText("Undid change");
        await row.click();
        await expect(inspector.getByRole("heading", { name })).toBeVisible();
      }

      await inspector.getByRole("button", { name: "Revision history" }).click();
      await expect(page.getByTestId("record-history")).toBeVisible();
      await runHistoryAction(page, action);
      await expect(page.getByTestId("toast")).toContainText(action === "undo" ? "Undid change" : "Redone");
      await expect(row).toHaveCount(0);
      await expect(inspector).toHaveCount(0);
    });
  }

  test("a delayed missing record read keeps the newer inspector selection", async ({ page }) => {
    await boot(page);
    await createNamedRecord(page, "Temporary Client");
    const read = await pauseFixtureCall(page, "readRecord");
    await runHistoryAction(page, "undo");
    await read.started();

    const inspector = page.getByTestId("inspector");
    const nextTitle = inspector.getByRole("heading", { name: "Northlight Studio" });
    await page.getByTestId("grid-row").filter({ hasText: "Northlight Studio" })
      .locator('[data-column="Name"]').click();
    await expect(nextTitle).toBeVisible();
    await read.release();
    await expect(page.getByTestId("toast")).toContainText("Undid change");
    await expect(nextTitle).toBeVisible();
  });

  test("a delayed undo read cannot close a record restored by redo", async ({ page }) => {
    await boot(page);
    const name = "Restored Client";
    await createNamedRecord(page, name);
    const row = page.getByTestId("grid-row").filter({ hasText: name });
    const title = page.getByTestId("inspector").getByRole("heading", { name });
    const read = await pauseFixtureCall(page, "readRecord", "SLAB_E_NOT_FOUND");

    await runHistoryAction(page, "undo");
    await read.started();
    await expect(row).toHaveCount(0);

    await runHistoryAction(page, "redo");
    await expect(page.getByTestId("toast")).toContainText("Redone");
    await expect(row).toBeVisible();
    await expect(title).toBeVisible();

    await read.release();
    await expect(page.getByTestId("toast")).toContainText("Undid change");
    await expect(title).toBeVisible();
  });

  for (const code of ["SLAB_E_CANCELLED", "SLAB_E_INTERNAL"]) {
    test(`a ${code} record refresh keeps the current inspector selection`, async ({ page }) => {
      await boot(page);
      const name = "Temporary Client";
      await createNamedRecord(page, name);
      const read = await pauseFixtureCall(page, "readRecord", code);

      const inspector = page.getByTestId("inspector");
      const refresh = page.evaluate(async (path) => {
        const { useStore } = await import(path) as typeof import("../src/store");
        await useStore.getState().refreshBundle();
      }, "/src/store.ts");

      await read.started();
      await read.release();
      await refresh;
      await expect(inspector.getByRole("heading", { name })).toBeVisible();
      await expect(page.getByTestId("toast")).toContainText(
        code === "SLAB_E_CANCELLED" ? "Record created" : "Record read interrupted",
      );
    });
  }

  test("double-clicking another row refreshes an open inspector", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "inspector double-click runs once at the laptop size");
    const errors = await boot(page);
    const rows = page.locator('[data-testid="grid-row"]');
    const firstTitle = (
      await rows.nth(0).locator('[data-column="Name"] .cell-text').innerText()
    ).trim();
    const secondTitle = (
      await rows.nth(1).locator('[data-column="Name"] .cell-text').innerText()
    ).trim();

    await rows.nth(0).click();
    await expect(page.getByTestId("inspector")).toBeVisible();
    await expect(page.getByTestId("inspector").locator("h2").first()).toHaveText(
      firstTitle,
    );

    await rows.nth(1).locator('[data-column="Name"]').dblclick();
    await expect(page.getByTestId("inspector").locator("h2").first()).toHaveText(
      secondTitle,
    );
    expect(errors).toEqual([]);
  });
});

test.describe("draft isolation", () => {
  test("a delayed grid click preserves a typed New Record draft", async ({ page }) => {
    test.skip(page.viewportSize()?.width !== 1440, "draft isolation runs once");
    const errors = await boot(page);
    await page.clock.install();
    await page.getByTestId("sub-toolbar").getByRole("button", { name: "+ New Record" }).click();
    const inspector = page.getByTestId("inspector");
    const name = inspector.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("Unsaved client");
    const row = page.getByTestId("grid-row").nth(1);
    await row.locator('[data-column="Name"]').click();
    await page.clock.fastForward(250);

    await expect(inspector.getByRole("heading", { name: "New Record" })).toBeVisible();
    await expect(name).toHaveValue("Unsaved client");
    await expect(page.locator(".grid-row.selected")).toHaveCount(0);
    await inspector.getByRole("button", { name: "Cancel" }).first().click();
    await row.click();
    await expect(row).toHaveAttribute("aria-selected", "true");
    expect(errors).toEqual([]);
  });

  test("a grid double-click does not steal an open draft", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "draft isolation runs once at the laptop size");
    const errors = await boot(page);
    await page.getByRole("button", { name: /New Record/ }).first().click();
    await expect(page.getByTestId("inspector")).toContainText("New Record");

    const row = page.locator('[data-testid="grid-row"]').nth(1);
    await row.locator('[data-column="Name"]').dblclick();
    await page
      .getByTestId("inspector")
      .getByRole("button", { name: "Cancel" })
      .first()
      .click();

    await expect(page.getByTestId("inspector")).not.toContainText("New Record");
    await expect(page.locator(".grid-row.selected")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Interface states: compact windows, live filtering, recovery, and save feedback
// ---------------------------------------------------------------------------

test.describe("interface states", () => {
  test("compact windows keep chrome contained and actions reachable @compact", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "compact pass runs once at the laptop size");
    const errors = await boot(page);

    for (const size of [
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(size);
      await settleLayout(page);
      await assertLayout(page);
      await expect(page.getByTestId("search-trigger")).toBeVisible();
      await expect(page.locator(".view-switcher")).toBeHidden();
      await expect(
        page.getByTestId("sub-toolbar").getByRole("button", { name: "+ New Record" }),
      ).toBeVisible();
    }

    await page.locator('[data-testid="grid-row"]').first().click();
    const inspector = page.getByTestId("inspector");
    await expect(inspector).toBeVisible();
    const inspectorBox = await inspector.boundingBox();
    expect(Math.round(inspectorBox?.width ?? 0)).toBe(366);
    await expect(page.locator(".inspector-scrim")).toBeVisible();
    await page
      .locator(".inspector-scrim")
      .click({ position: { x: 8, y: 120 } });
    await expect(inspector).toBeHidden();

    await page.keyboard.press("Meta+2");
    const notice = page.getByTestId("compact-view-notice");
    await expect(notice).toContainText("Form Studio needs a wider window");
    await notice.getByRole("button", { name: "Back to Table" }).click();
    await expect(page.getByTestId("grid-pane")).toBeVisible();
    await page.keyboard.press("Meta+3");
    await expect(notice).toContainText("Relations & Schema needs a wider window");
    await notice.getByRole("button", { name: "Back to Table" }).click();
    await expect(page.getByTestId("grid-pane")).toBeVisible();
    // Returning to Table restores the last selected record's inspector.
    // Dismiss the compact sheet again before using the table sub-toolbar.
    await expect(inspector).toBeVisible();
    await page
      .locator(".inspector-scrim")
      .click({ position: { x: 8, y: 120 } });
    await expect(inspector).toBeHidden();

    await page.getByTestId("search-trigger").click();
    await expect(page.getByTestId("command-palette")).toBeVisible();
    await expect(
      page.getByTestId("command-palette").getByRole("option", {
        name: "Open Form Studio",
      }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    const more = page.getByLabel("More table actions");
    await more.click();
    await expect(page.getByRole("menuitem", { name: "Add column…" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menuitem", { name: "Add column…" })).toBeHidden();
    await expect(more).toBeFocused();
    await assertLayout(page);
    expect(errors).toEqual([]);
  });

  test("filtering applies while typing and reports matches", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "live filter pass runs once");
    const errors = await boot(page);
    const filter = page.locator(".table-filter input");

    await filter.fill("Hira");
    await expect(page.getByTestId("grid-row")).toHaveCount(1);
    await expect(page.getByTestId("grid-row").first()).toContainText("Hiraya Ceramics");
    await expect(page.getByTestId("status-bar")).toContainText("1 match");

    await filter.fill("zzz");
    await expect(page.getByText("No records match “zzz”")).toBeVisible();
    await expect(page.getByTestId("status-bar")).toContainText("0 matches");
    await page
      .locator(".grid-empty-state")
      .getByRole("button", { name: "Clear Filter" })
      .click();
    await expect(page.getByTestId("grid-row")).toHaveCount(3);
    await expect(page.getByTestId("status-bar")).toContainText("3 rows");
    expect(errors).toEqual([]);
  });

  test("filter waits for IME composition to finish", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "IME filter pass runs once");
    const errors = await boot(page);
    const filter = page.locator(".table-filter input");
    const status = page.getByTestId("status-bar");
    await filter.focus();
    await filter.evaluate((element) => {
      element.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true, data: "" }),
      );
    });
    await page.keyboard.type("Hira");
    await page.waitForTimeout(400);
    await expect(status).toContainText("3 rows");
    await filter.evaluate((element) => {
      element.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "Hira" }),
      );
    });
    await expect(status).toContainText("1 match");
    expect(errors).toEqual([]);
  });

  test("an empty workspace never offers table-only commands", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "empty workspace pass runs once");
    const errors = await boot(page, { fixture: "empty" });
    await page.getByTestId("search-trigger").click();
    const palette = page.getByTestId("command-palette");

    await expect(palette.getByRole("option", { name: "New record" })).toHaveCount(0);
    await expect(palette.getByRole("option", { name: "New relation" })).toHaveCount(0);
    await expect(
      palette.getByRole("option", { name: "Load sample workspace" }),
    ).toBeVisible();
    await palette.getByRole("option", { name: "Open Relations & Schema" }).click();
    await expect(page.getByTestId("empty-schema")).toBeVisible();
    await expect(page.getByTestId("empty-schema")).toContainText("No tables to relate");
    expect(errors).toEqual([]);
  });

  test("a failed page read keeps the rows and offers retry", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "recovery pass runs once");
    const errors = await boot(page);
    await page.evaluate(async () => {
      const { api, SlabError } = (await import("/src/api.ts")) as typeof import(
        "../src/api"
      );
      const original = api.pageRows;
      Reflect.set(api, "pageRows", async () => {
        Reflect.set(api, "pageRows", original);
        throw new SlabError("SLAB_E_INTERNAL", "Fixture read failed");
      });
    });

    await page.locator('.grid-head-cell[data-column="Name"]').click();
    const bar = page.locator(".grid-error-bar");
    await expect(bar).toBeVisible();
    await expect(bar).toContainText("Fixture read failed");
    await expect(page.getByTestId("grid-row").first()).toBeVisible();

    await bar.getByRole("button", { name: "Retry" }).click();
    await expect(bar).toBeHidden();
    await expect(page.getByTestId("grid-row").first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("the grid exposes row, column, sort, and active-cell semantics", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "grid semantics pass runs once");
    const errors = await boot(page);
    const grid = page.getByTestId("grid-scroll");

    await expect(grid).toHaveAttribute("role", "grid");
    await expect(grid).toHaveAttribute("aria-rowcount", "4");
    await expect(grid).toHaveAttribute("aria-colcount", "6");
    await expect(page.locator('.grid-header [role="columnheader"]')).toHaveCount(6);
    await expect(page.locator('[data-testid="grid-row"][role="row"]')).toHaveCount(3);
    await expect(page.locator('[role="gridcell"]')).toHaveCount(18);

    await grid.focus();
    await page.keyboard.press("ArrowDown");
    await expect(grid).toHaveAttribute("aria-activedescendant", "grid-cell-2-0");
    await expect(
      page.locator('[data-testid="grid-row"][data-record-id="2"]'),
    ).toHaveAttribute("aria-selected", "true");

    const nameHeader = page.locator('.grid-head-cell[data-column="Name"]');
    await expect(nameHeader).toHaveAttribute("aria-sort", "none");
    await nameHeader.click();
    await expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
    await nameHeader.click();
    await expect(nameHeader).toHaveAttribute("aria-sort", "descending");
    expect(errors).toEqual([]);
  });

  test("horizontal overflow shows a fade until the end", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "overflow pass runs once");
    const errors = await boot(page, { fixture: "stress" });
    const grid = page.getByTestId("grid-scroll");
    await expect(page.locator(".grid-fade")).toBeVisible();
    await grid.evaluate((node) => {
      node.scrollLeft = node.scrollWidth;
    });
    await expect(page.locator(".grid-fade")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("control borders and body text meet contrast", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "contrast pass runs once");
    const errors = await boot(page);
    await openInspector(page);
    const measure = () =>
      page.evaluate(() => {
        const parse = (value: string) =>
          (value.match(/[\d.]+/g) ?? []).map((part) => Number(part));
        const composite = (front: number[], back: number[]) => {
          const alpha = front[3] ?? 1;
          return [0, 1, 2].map(
            (index) => (front[index] ?? 0) * alpha + (back[index] ?? 0) * (1 - alpha),
          );
        };
        const luminance = (color: number[]) => {
          const channels = color.map((channel) => {
            const value = channel / 255;
            return value <= 0.03928
              ? value / 12.92
              : ((value + 0.055) / 1.055) ** 2.4;
          });
          return (
            0.2126 * (channels[0] ?? 0) +
            0.7152 * (channels[1] ?? 0) +
            0.0722 * (channels[2] ?? 0)
          );
        };
        const ratio = (left: number[], right: number[]) => {
          const a = luminance(left);
          const b = luminance(right);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        };
        const field = document.querySelector<HTMLElement>(
          ".record-form input.field-input",
        );
        const fieldStyle = field ? getComputedStyle(field) : null;
        const fieldBackground = fieldStyle
          ? parse(fieldStyle.backgroundColor)
          : [255, 255, 255];
        const border = fieldStyle
          ? composite(parse(fieldStyle.borderTopColor), fieldBackground)
          : fieldBackground;
        const row = document.querySelector<HTMLElement>(
          ".grid-row:not(.selected)",
        );
        const cell = row?.querySelector<HTMLElement>(".cell-text");
        const rowStyle = row ? getComputedStyle(row) : null;
        const cellStyle = cell ? getComputedStyle(cell) : null;
        return {
          border: ratio(border, fieldBackground),
          cellText:
            rowStyle && cellStyle
              ? ratio(parse(cellStyle.color), parse(rowStyle.backgroundColor))
              : 0,
        };
      });
    const light = await measure();
    expect(light.border).toBeGreaterThanOrEqual(3);
    expect(light.cellText).toBeGreaterThanOrEqual(4.5);

    await page.getByTestId("appearance-button").click();
    await page
      .getByTestId("appearance-popover")
      .getByRole("button", { name: "Dark", exact: true })
      .click();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
    const dark = await measure();
    expect(dark.border).toBeGreaterThanOrEqual(3);
    expect(dark.cellText).toBeGreaterThanOrEqual(4.5);
    expect(errors).toEqual([]);
  });

  test("form studio warns before discarding a dirty draft", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "form dirty pass runs once");
    const errors = await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const name = page.getByRole("textbox", { name: "Form name" });
    await name.fill("Dirty client form");
    await expect(page.locator(".studio-dirty")).toHaveText("Unsaved");

    page.once("dialog", (dialog) => void dialog.dismiss());
    await page.getByRole("button", { name: "New Form", exact: true }).click();
    await expect(name).toHaveValue("Dirty client form");

    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "New Form", exact: true }).click();
    await expect(name).not.toHaveValue("Dirty client form");
    expect(errors).toEqual([]);
  });

  test("ten thousand rows stay virtualized and page by cursor", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "bulk pass runs once");
    const errors = await boot(page, { fixture: "bulk" });
    const status = page.getByTestId("status-bar");

    await expect(status).toContainText("10,000 rows");
    await expect(status).toContainText("200 loaded");
    const rendered = await page.locator('[data-testid="grid-row"]').count();
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(100);
    await assertLayout(page);

    const grid = page.getByTestId("grid-scroll");
    await grid.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect(status).toContainText("400 loaded");
    await expect(
      page.locator('[data-testid="grid-row"][data-record-id="201"]'),
    ).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("inspector reports a completed autosave", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "save feedback pass runs once");
    const errors = await boot(page);
    await openInspector(page);
    const inspector = page.getByTestId("inspector");
    const name = inspector
      .locator(".record-form")
      .getByRole("textbox", { name: "Name", exact: true })
      .first();
    const original = await name.inputValue();

    await name.fill(`${original} — edited`);
    await name.press("Tab");
    await expect(inspector.locator(".save-status")).toHaveText("Saved");
    await expect(inspector.locator(".record-heading h2")).toHaveText(
      `${original} — edited`,
    );
    await page.waitForTimeout(2_800);
    await expect(inspector.locator(".save-status")).toHaveText("Saved");
    expect(errors).toEqual([]);
  });

  test("a failed field save keeps the failure visible and retries", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "save recovery pass runs once");
    const errors = await boot(page);
    await openInspector(page);
    const inspector = page.getByTestId("inspector");
    const notes = inspector.locator('.record-form textarea[aria-label="Notes"]');
    await notes.fill("Revised scope for the autumn catalogue.");
    await page.evaluate(async () => {
      const { api, SlabError } = (await import("/src/api.ts")) as typeof import(
        "../src/api"
      );
      const original = api.updateRow;
      Reflect.set(api, "updateRow", async () => {
        Reflect.set(api, "updateRow", original);
        throw new SlabError("SLAB_E_INTERNAL", "The record could not be saved.");
      });
    });
    await notes.press("Tab");
    const status = inspector.locator(".save-status");
    await expect(status).toContainText("Not saved");
    await expect(status.getByRole("button", { name: "Retry" })).toBeVisible();
    await status.getByRole("button", { name: "Retry" }).click();
    await expect(status).toHaveText("Saved");
    await expect(notes).toHaveValue("Revised scope for the autumn catalogue.");
    expect(errors).toEqual([]);
  });
});

test.describe("grid edge cases", () => {
  test("a pointer click makes the clicked cell active", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "active cell pass runs once");
    const errors = await boot(page);
    const grid = page.getByTestId("grid-scroll");
    const cell = page.locator(
      '[data-testid="grid-row"][data-record-id="2"] .grid-cell[aria-colindex="4"]',
    );

    await cell.click();
    await expect(cell).toHaveClass(/\bfocused\b/);
    await expect(grid).toHaveAttribute("aria-activedescendant", "grid-cell-2-2");
    expect(errors).toEqual([]);
  });

  test("sorting from a header does not select a row", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "header focus pass runs once");
    const errors = await boot(page);

    await page.locator('.grid-head-cell[data-column="Name"]').click();
    await expect(
      page.locator('.grid-head-cell[data-column="Name"]'),
    ).toHaveAttribute("aria-sort", "ascending");
    await page.waitForTimeout(250);
    await expect(page.locator('[data-testid="grid-row"][aria-selected="true"]')).toHaveCount(0);
    await expect(page.getByTestId("inspector")).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("a new sort order clears the stale active cell", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "sort reset pass runs once");
    const errors = await boot(page);
    const grid = page.getByTestId("grid-scroll");

    await grid.focus();
    await page.keyboard.press("ArrowDown");
    await expect(grid).toHaveAttribute("aria-activedescendant", "grid-cell-2-0");
    await page.locator('.grid-head-cell[data-column="Name"]').click();
    await page.locator('.grid-head-cell[data-column="Name"]').click();
    await expect(
      page.locator('.grid-head-cell[data-column="Name"]'),
    ).toHaveAttribute("aria-sort", "descending");
    await expect(page.locator(".grid-cell.focused")).toHaveCount(0);
    await expect(grid).not.toHaveAttribute("aria-activedescendant", /.+/);
    expect(errors).toEqual([]);
  });

  test("Escape returns focus to the export button", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "export menu pass runs once");
    const errors = await boot(page);
    const opener = page.getByTestId("sub-toolbar").getByRole("button", { name: "Export" });

    await opener.click();
    const menu = page.getByTestId("sub-toolbar").getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem")).toHaveCount(3);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(opener).toBeFocused();
    expect(errors).toEqual([]);
  });

  test("dropping the sorted and filtered column keeps the grid readable", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "schema reconcile pass runs once");
    const errors = await boot(page, { fixture: "stress" });
    const select = page.getByLabel("Filter column");
    const filter = page.locator(".table-filter input");

    await page.locator('.grid-head-cell[data-column="Column 03"]').click();
    await select.selectOption("Column 02");
    await filter.fill("x");
    await expect(page.getByTestId("status-bar")).toContainText("match");

    await page.evaluate(async () => {
      const { useStore } = (await import("/src/store.ts")) as typeof import(
        "../src/store"
      );
      await useStore.getState().dropColumn("Wide", "Column 03");
      await useStore.getState().dropColumn("Wide", "Column 02");
    });

    await expect(page.locator('.grid-head-cell[data-column="Column 02"]')).toHaveCount(0);
    await expect(page.locator(".grid-error-bar, .grid-error-state")).toHaveCount(0);
    await expect(page.getByTestId("grid-row").first()).toBeVisible();
    await expect(filter).toHaveValue("");
    await expect(select).toHaveValue("Column 01");
    expect(errors).toEqual([]);
  });

  test("the filter column skips a leading computed column", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "filter column pass runs once");
    const errors = await boot(page, { fixture: "stress" });

    await page.evaluate(async () => {
      const { useStore } = (await import("/src/store.ts")) as typeof import(
        "../src/store"
      );
      const ok = await useStore.getState().createTable({
        name: "Derived",
        columns: [
          { name: "Twice", ty: { kind: "formula", expression: "2 * 2" }, required: false, unique: false, default: null },
          { name: "Label", ty: { kind: "text" }, required: false, unique: false, default: null },
        ],
      });
      if (!ok) throw new Error("fixture table was not created");
    });

    await expect(page.getByLabel("Filter column")).toHaveValue("Label");
    await expect(page.locator(".table-filter input")).toHaveAttribute(
      "placeholder",
      "Search Label…",
    );
    expect(errors).toEqual([]);
  });
});

test.describe("view routing edge cases", () => {
  async function activeTableName(page: Page): Promise<string> {
    return page.evaluate(async () => {
      const { useStore } = (await import("/src/store.ts")) as typeof import(
        "../src/store"
      );
      return useStore.getState().activeTable ?? "";
    });
  }

  test("choosing the active table from Schema view returns to its grid", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "routing pass runs once");
    const errors = await boot(page);
    const table = await activeTableName(page);

    await page.keyboard.press("Meta+3");
    await expect(page.locator(".schema-view")).toBeVisible();
    await selectSidebarItem(page, table);
    await expect(page.getByTestId("grid-pane")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a palette record hit in the active table opens it from Schema view", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "routing pass runs once");
    const errors = await boot(page);

    await page.keyboard.press("Meta+3");
    await expect(page.locator(".schema-view")).toBeVisible();
    await page.keyboard.press("Meta+k");
    await page.getByLabel("Search records and commands").fill("Hiraya");
    await page
      .getByTestId("command-palette")
      .getByRole("option", { name: /Hiraya Ceramics/ })
      .click();
    await expect(page.getByTestId("grid-pane")).toBeVisible();
    await expect(
      page.getByTestId("inspector").getByRole("heading", { name: "Hiraya Ceramics" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("New Record from Schema view opens the draft beside the grid", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "routing pass runs once");
    const errors = await boot(page);

    await page.keyboard.press("Meta+3");
    await expect(page.locator(".schema-view")).toBeVisible();
    await page.keyboard.press("Meta+n");
    await expect(page.getByTestId("grid-pane")).toBeVisible();
    await expect(
      page.getByTestId("inspector").getByRole("button", { name: "Create Record" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("Escape in the palette leaves the audit drawer open", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "layered escape pass runs once");
    const errors = await boot(page);

    await page.keyboard.press("Meta+4");
    await expect(page.getByTestId("audit-drawer")).toBeVisible();
    await page.keyboard.press("Meta+k");
    await expect(page.getByTestId("command-palette")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("command-palette")).toBeHidden();
    await expect(page.getByTestId("audit-drawer")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("IME composition Enter does not run a palette command", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "palette IME pass runs once");
    const errors = await boot(page);

    await page.keyboard.press("Meta+k");
    const search = page.getByLabel("Search records and commands");
    await search.fill("Hiraya");
    await expect(
      page.getByTestId("command-palette").getByRole("option", { name: /Hiraya Ceramics/ }),
    ).toBeVisible();
    // WebKit reports the committing Enter with keyCode 229 after
    // compositionend has already cleared isComposing.
    await search.evaluate((node) => {
      node.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true }),
      );
    });
    await page.waitForTimeout(120);
    await expect(page.getByTestId("command-palette")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a schema error clears when another table is chosen", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "schema banner pass runs once");
    const errors = await boot(page);
    await selectSidebarItem(page, "Relations & Schema");
    await page.locator(".schema-node").filter({ hasText: "Invoices" }).click();
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Delete column Tax Rate" }).click();
    await expect(page.getByTestId("schema-error")).toBeVisible();

    await page.locator(".schema-node").filter({ hasText: "Clients" }).click();
    await expect(page.getByLabel("Table name")).toHaveValue("Clients");
    await expect(page.getByTestId("schema-error")).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("a record draft ends when an undo removes its table", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "draft reset pass runs once");
    const errors = await boot(page);
    const original = await activeTableName(page);

    await page.evaluate(async () => {
      const { useStore } = (await import("/src/store.ts")) as typeof import(
        "../src/store"
      );
      const ok = await useStore.getState().createTable({
        name: "Scratch",
        columns: [
          { name: "Name", ty: { kind: "text" }, required: false, unique: false, default: null },
        ],
      });
      if (!ok) throw new Error("fixture table was not created");
    });
    await page.getByTestId("sub-toolbar").getByRole("button", { name: "+ New Record" }).click();
    const inspector = page.getByTestId("inspector");
    await inspector.getByRole("textbox", { name: "Name", exact: true }).fill("carried over");

    await page.evaluate(async () => {
      const { useStore } = (await import("/src/store.ts")) as typeof import(
        "../src/store"
      );
      await useStore.getState().undo();
    });
    await expect(page.getByTestId("sidebar").locator(".source-row.active")).toContainText(
      original,
    );
    await expect(inspector.getByRole("button", { name: "Create Record" })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("closing the workspace dismisses its overlays and integrity result", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "workspace reset pass runs once");
    const errors = await boot(page);

    await page.keyboard.press("Meta+4");
    await expect(page.getByTestId("audit-drawer")).toBeVisible();
    const state = await page.evaluate(async () => {
      const { useStore } = (await import("/src/store.ts")) as typeof import(
        "../src/store"
      );
      useStore.setState({ integrity: "error", integrityCheckedAt: Date.now() });
      await useStore.getState().closeWorkspace();
      const after = useStore.getState();
      return {
        auditOpen: after.auditOpen,
        audit: after.audit.length,
        integrity: after.integrity,
        checkedAt: after.integrityCheckedAt,
      };
    });
    expect(state).toEqual({ auditOpen: false, audit: 0, integrity: "unchecked", checkedAt: null });
    await expect(page.getByTestId("audit-drawer")).toBeHidden();
    expect(errors).toEqual([]);
  });
});

test.describe("form draft persistence", () => {
  test("an unsaved form survives leaving Form view", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "form draft pass runs once");
    const errors = await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const name = page.getByRole("textbox", { name: "Form name" });
    await name.fill("Kept client form");

    await page.keyboard.press("Meta+1");
    await expect(page.getByTestId("grid-pane")).toBeVisible();
    await page.getByRole("tab", { name: "Form" }).click();
    await expect(name).toHaveValue("Kept client form");
    await expect(page.locator(".studio-dirty")).toHaveText("Unsaved");

    await selectTable(page, "Invoices");
    await page.getByRole("tab", { name: "Form" }).click();
    await selectTable(page, "Clients");
    await page.getByRole("tab", { name: "Form" }).click();
    await expect(name).toHaveValue("Kept client form");
    expect(errors).toEqual([]);
  });

  test("an unsaved form survives the compact-window notice", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "form draft pass runs once");
    const errors = await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const name = page.getByRole("textbox", { name: "Form name" });
    await name.fill("Resized client form");

    await page.setViewportSize({ width: 700, height: 840 });
    await expect(name).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(name).toHaveValue("Resized client form");
    expect(errors).toEqual([]);
  });

  test("a saved form clears its draft", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "form draft pass runs once");
    const errors = await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const name = page.getByRole("textbox", { name: "Form name" });
    await name.fill("Saved client form");
    await page.getByRole("button", { name: "Save Form", exact: true }).click();
    await expect(page.locator(".studio-dirty")).toHaveCount(0);

    await page.keyboard.press("Meta+1");
    await page.getByRole("tab", { name: "Form" }).click();
    await expect(name).toHaveValue("Saved client form");
    await expect(page.locator(".studio-dirty")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("choosing the saved layout over a new form asks, then restores it", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "form draft pass runs once");
    const errors = await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const name = page.getByRole("textbox", { name: "Form name" });
    const picker = page.getByRole("combobox", { name: "Form layout" });
    const original = await name.inputValue();
    const savedId = await picker.inputValue();

    await page.getByRole("button", { name: "New Form", exact: true }).click();
    await name.fill("Throwaway form");
    await expect(picker).toHaveValue("");

    page.once("dialog", (dialog) => void dialog.dismiss());
    await picker.selectOption(savedId);
    await expect(name).toHaveValue("Throwaway form");
    await expect(picker).toHaveValue("");

    page.once("dialog", (dialog) => void dialog.accept());
    await picker.selectOption(savedId);
    await expect(name).toHaveValue(original);
    await expect(picker).toHaveValue(savedId);
    await expect(page.locator(".studio-dirty")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test.describe("audit log paging", () => {
  test("undo inside the audit log reloads its entries", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "audit refresh pass runs once");
    const errors = await boot(page);
    await createNamedRecord(page, "Audit refresh probe");
    await page.keyboard.press("Meta+4");
    const drawer = page.getByTestId("audit-drawer");
    await expect(drawer).toBeVisible();
    await page.evaluate(async () => {
      const { api } = (await import("/src/api.ts")) as typeof import("../src/api");
      const original = api.auditEntries;
      Reflect.set(api, "auditEntries", async (limit?: number, offset?: number) => {
        const entries = await original(limit, offset);
        return entries.map((entry, index) =>
          index === 0 ? { ...entry, summary: "Reloaded after undo" } : entry,
        );
      });
    });

    await drawer.getByRole("button", { name: "Undo" }).click();
    await expect(drawer.getByText("Reloaded after undo")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("older audit entries load on request", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "audit paging pass runs once");
    const errors = await boot(page);
    await page.evaluate(async () => {
      const { api } = (await import("/src/api.ts")) as typeof import("../src/api");
      const original = api.auditEntries;
      Reflect.set(api, "auditEntries", async (limit = 100, offset = 0) => {
        const [template] = await original(1, 0);
        if (!template) throw new Error("fixture has no audit entries");
        const total = 130;
        const count = Math.max(0, Math.min(limit, total - offset));
        return Array.from({ length: count }, (_, index) => ({
          ...template,
          id: total - offset - index,
          summary: `Entry ${total - offset - index}`,
        }));
      });
    });

    await page.keyboard.press("Meta+4");
    const drawer = page.getByTestId("audit-drawer");
    await expect(drawer.locator(".audit-entry")).toHaveCount(100);
    await expect(page.getByTestId("status-bar")).toContainText("100+ audit entries");
    await drawer.getByRole("button", { name: "Show Older Entries" }).click();
    await expect(drawer.locator(".audit-entry")).toHaveCount(130);
    await expect(drawer.getByText("Entry 1", { exact: true })).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Show Older Entries" })).toHaveCount(0);
    await expect(page.getByTestId("status-bar")).toContainText("130 audit entries");
    expect(errors).toEqual([]);
  });
});

test.describe("recent workspace", () => {
  test("a schema read failure keeps the launcher error instead of reporting success", async ({ page }) => {
    test.skip(page.viewportSize()?.width !== 1440, "workspace failure pass runs once");
    const errors = await boot(page);
    const result = await page.evaluate(async () => {
      const { useStore } = await import("/src/store.ts");
      const { api } = await import("/src/api.ts");
      const getSchema = api.getSchema;
      api.getSchema = async () => { throw new Error("Schema read failed"); };
      try {
        const opened = await useStore.getState().openWorkspace("Unreadable.slab");
        return { opened, recent: localStorage.getItem("slabbase.recent") };
      } finally {
        api.getSchema = getSchema;
      }
    });
    expect(result).toEqual({ opened: false, recent: null });
    await expect(page.getByRole("button", { name: "Open Workspace", exact: true })).toBeVisible();
    await expect(page.getByTestId("toast")).toContainText("Schema read failed");
    expect(errors).toEqual([]);
  });

  test("only a workspace that opened becomes the recent one", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "recent path pass runs once");
    const errors = await boot(page);

    const recent = await page.evaluate(async () => {
      const { useStore } = (await import("/src/store.ts")) as typeof import(
        "../src/store"
      );
      const { api, SlabError } = (await import("/src/api.ts")) as typeof import(
        "../src/api"
      );
      const results: (string | null)[] = [];
      window.localStorage.removeItem("slabbase.recent");

      await useStore.getState().openWorkspace("/Users/test/Studio.slab");
      results.push(window.localStorage.getItem("slabbase.recent"));

      const original = api.openWorkspace;
      const fail = async () => {
        throw new SlabError("SLAB_E_IO", "workspace could not be opened");
      };
      Reflect.set(api, "openWorkspace", fail);
      await useStore.getState().openWorkspace("/Users/test/Broken.txt");
      results.push(window.localStorage.getItem("slabbase.recent"));

      // A recent workspace that no longer opens is forgotten.
      await useStore.getState().openWorkspace("/Users/test/Studio.slab");
      results.push(window.localStorage.getItem("slabbase.recent"));
      Reflect.set(api, "openWorkspace", original);
      return results;
    });

    expect(recent).toEqual(["/Users/test/Studio.slab", "/Users/test/Studio.slab", null]);
    expect(errors).toEqual([]);
  });
});

test.describe("keyboard menus and palette", () => {
  test("the workspace menu takes focus and supports arrow keys", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "menu keyboard pass runs once");
    const errors = await boot(page);
    const opener = page.getByTestId("workspace-switcher");
    const menu = page.locator(".workspace-menu");

    await opener.focus();
    await page.keyboard.press("Enter");
    const items = menu.getByRole("menuitem");
    await expect(items.first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press("End");
    await expect(items.last()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(items.first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(opener).toBeFocused();

    // The arrow keys continue from the row under a resting pointer.
    await opener.click();
    await items.nth(2).hover();
    await page.keyboard.press("ArrowDown");
    await expect(items.nth(3)).toBeFocused();
    await expect(menu.locator("button:hover")).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    expect(errors).toEqual([]);
  });

  test("the export menu moves focus with arrow keys", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "menu keyboard pass runs once");
    const errors = await boot(page);
    const opener = page.getByTestId("sub-toolbar").getByRole("button", { name: "Export" });

    await opener.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByTestId("sub-toolbar").getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "CSV" })).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(menu.getByRole("menuitem", { name: "SQL Script" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(menu).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("the view switcher is one tab stop with arrow-key selection", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "tabs keyboard pass runs once");
    const errors = await boot(page);
    const tabs = page.getByRole("tablist", { name: "Workspace view" }).getByRole("tab");

    await expect(tabs.nth(0)).toHaveAttribute("tabindex", "0");
    await expect(tabs.nth(1)).toHaveAttribute("tabindex", "-1");
    await expect(tabs.nth(0)).toHaveAttribute("aria-controls", "workspace-view");
    await expect(page.locator("#workspace-view")).toHaveCount(1);

    await tabs.nth(0).focus();
    await page.keyboard.press("ArrowRight");
    await expect(tabs.nth(1)).toBeFocused();
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("End");
    await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowRight");
    await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("grid-pane")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("the palette is a combobox that announces its active option", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "palette semantics pass runs once");
    const errors = await boot(page);
    await page.keyboard.press("Meta+k");
    const input = page.getByRole("combobox", { name: "Search records and commands" });
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute("aria-expanded", "true");
    const listbox = page.getByTestId("command-palette").getByRole("listbox");
    await expect(listbox).toBeVisible();

    await page.keyboard.press("ArrowDown");
    const activeId = await input.getAttribute("aria-activedescendant");
    expect(activeId).toBeTruthy();
    await expect(page.locator(`[id="${activeId}"]`)).toHaveAttribute("aria-selected", "true");
    await expect(listbox.getByRole("option").nth(1)).toHaveAttribute("id", activeId!);

    await input.fill("zzzz-no-match");
    await expect(input).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("command-palette").getByRole("status")).toHaveText(
      "No results",
    );
    await page.keyboard.press("Tab");
    await expect(input).toBeFocused();
    expect(errors).toEqual([]);
  });
});

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => window.setTimeout(resolve, 60)));
}

test.describe("record and form saves", () => {
  for (const target of ["saved layout", "new form"]) {
    test(`discard after a failed save opens the ${target}`, async ({ page }) => {
      test.skip(page.viewportSize()?.width !== 1440, "form confirmation runs once");
      const errors = await boot(page);
      await page.getByRole("tab", { name: "Form" }).click();
      const name = page.getByRole("textbox", { name: "Form name" });
      const picker = page.getByRole("combobox", { name: "Form layout" });
      const savedId = await picker.inputValue();
      const savedName = await name.inputValue();
      const newForm = page.getByRole("button", { name: "New Form", exact: true });
      await newForm.click();
      const defaultName = await name.inputValue();
      await name.fill("Discard this draft");
      const save = await pauseFixtureCall(page, "saveLayout", "SLAB_E_IO");
      await page.getByRole("button", { name: "Save Form" }).click();
      await save.started();

      // A native sheet lets the save finish while the user is deciding.
      await page.evaluate(() => {
        window.__TAURI_INTERNALS__ = {
          invoke: async () => {
            window.__slabTestReleaseFixtureCall?.();
            return "Discard";
          },
        };
      });
      if (target === "saved layout") await picker.selectOption(savedId);
      else await newForm.click();
      await expect(page.getByTestId("toast")).toContainText("SLAB_E_IO");
      await expect(name).toHaveValue(target === "saved layout" ? savedName : defaultName);
      await expect(picker).toHaveValue(target === "saved layout" ? savedId : "");
      expect(errors).toEqual([]);
    });
  }

  test("a discard prompt cannot replace later form edits", async ({ page }) => {
    test.skip(page.viewportSize()?.width !== 1440, "form confirmation runs once");
    const errors = await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const name = page.getByRole("textbox", { name: "Form name" });
    await name.fill("Original draft");
    const confirm = await page.evaluateHandle(() => {
      let confirm!: () => void;
      window.__TAURI_INTERNALS__ = {
        invoke: () => new Promise((resolve) => { confirm = () => resolve("Discard"); }),
      };
      return () => confirm();
    });
    await page.getByRole("button", { name: "New Form", exact: true }).click();
    await name.fill("Later edits");
    await confirm.evaluate((accept) => accept());
    await expect(name).toHaveValue("Later edits");
    await expect(page.locator(".studio-dirty")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("returning to a saved layout keeps its write pending after discard", async ({ page }) => {
    test.skip(page.viewportSize()?.width !== 1440, "saved layout pass runs once");
    const errors = await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const picker = page.getByRole("combobox", { name: "Form layout" });
    const name = page.getByRole("textbox", { name: "Form name" });
    const save = page.getByRole("button", { name: "Save Form", exact: true });
    const undo = page.getByTestId("toolbar").locator('button[title$="(⌘Z)"]');
    const savedId = await picker.inputValue();
    await name.fill("Before");
    await save.click();
    await expect(undo).toBeEnabled();
    await name.fill("After");
    const call = await pauseFixtureCall(page, "saveLayout");
    await save.click();
    await call.started();
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "New Form", exact: true }).click();
    await expect(save).toBeEnabled();
    page.once("dialog", (dialog) => void dialog.accept());
    await picker.selectOption(savedId);
    await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await expect(undo).toBeDisabled();
    await call.release();
    await expect(name).toHaveValue("After");
    await undo.click();
    await expect(name).toHaveValue("Before");
    expect(errors).toEqual([]);
  });

  test("returning to Form before the first save finishes keeps one layout", async ({ page }) => {
    test.skip(page.viewportSize()?.width !== 1440, "form save pass runs once");
    const errors = await boot(page);
    const form = page.getByRole("tab", { name: "Form" });
    await form.click();
    const picker = page.getByRole("combobox", { name: "Form layout" });
    const count = await picker.locator("option").count();
    const name = page.getByRole("textbox", { name: "Form name" });
    const save = page.getByRole("button", { name: "Save Form", exact: true });
    await page.getByRole("button", { name: "New Form", exact: true }).click();
    await name.fill("First save");
    const call = await pauseFixtureCall(page, "saveLayout");
    await save.click();
    await call.started();
    await page.getByRole("tab", { name: "Table", exact: true }).click();
    await expect(page.getByTestId("grid-pane")).toBeVisible();
    await form.click();
    await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await name.fill("Edited after returning");
    await call.release();

    await expect(picker).not.toHaveValue("");
    const id = await picker.inputValue();
    await expect(name).toHaveValue("Edited after returning");
    await expect(page.locator(".studio-dirty")).toBeVisible();
    await save.click();
    await expect(page.locator(".studio-dirty")).toHaveCount(0);
    await expect(picker).toHaveValue(id);
    await expect(picker.locator("option")).toHaveCount(count + 1);
    expect(errors).toEqual([]);
  });

  test("a first form save that lands after leaving Form view keeps one layout", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "form save pass runs once");
    const errors = await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const picker = page.getByRole("combobox", { name: "Form layout" });
    const saved = await picker.locator("option").count();

    await page.getByRole("button", { name: "New Form", exact: true }).click();
    await page.getByRole("textbox", { name: "Form name" }).fill("Background save form");
    const call = await pauseFixtureCall(page, "saveLayout");
    await page.getByRole("button", { name: "Save Form", exact: true }).click();
    await call.started();
    await page.keyboard.press("Meta+1");
    await expect(page.getByTestId("grid-pane")).toBeVisible();
    await call.release();
    await settle(page);

    await page.getByRole("tab", { name: "Form" }).click();
    await expect(picker.locator('option[value=""]')).toHaveCount(0);
    await expect(picker.locator("option")).toHaveCount(saved + 1);
    expect(errors).toEqual([]);
  });

  test("edits made during a first save return with the new layout", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "form save pass runs once");
    const errors = await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const name = page.getByRole("textbox", { name: "Form name" });
    const picker = page.getByRole("combobox", { name: "Form layout" });
    const savedId = await picker.inputValue();
    const saved = await picker.locator("option").count();

    await page.getByRole("button", { name: "New Form", exact: true }).click();
    await name.fill("Background save form");
    const call = await pauseFixtureCall(page, "saveLayout");
    await page.getByRole("button", { name: "Save Form", exact: true }).click();
    await call.started();
    await name.fill("Background save form, edited");
    await page.keyboard.press("Meta+1");
    await expect(page.getByTestId("grid-pane")).toBeVisible();
    await call.release();
    await settle(page);

    await page.getByRole("tab", { name: "Form" }).click();
    await expect(name).toHaveValue("Background save form, edited");
    await expect(picker).not.toHaveValue(savedId);
    await expect(picker).not.toHaveValue("");
    await expect(page.locator(".studio-dirty")).toHaveCount(1);
    await page.getByRole("button", { name: "Save Form", exact: true }).click();
    await expect(page.locator(".studio-dirty")).toHaveCount(0);
    await expect(picker.locator("option")).toHaveCount(saved + 1);
    expect(errors).toEqual([]);
  });

  test("a discarded new form's late save leaves the saved form's edits alone", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "form save pass runs once");
    const errors = await boot(page);
    await page.getByRole("tab", { name: "Form" }).click();
    const name = page.getByRole("textbox", { name: "Form name" });
    const picker = page.getByRole("combobox", { name: "Form layout" });
    const savedId = await picker.inputValue();

    await page.getByRole("button", { name: "New Form", exact: true }).click();
    await name.fill("Throwaway form");
    const call = await pauseFixtureCall(page, "saveLayout");
    await page.getByRole("button", { name: "Save Form", exact: true }).click();
    await call.started();
    page.once("dialog", (dialog) => void dialog.accept());
    await picker.selectOption(savedId);
    await expect(picker).toHaveValue(savedId);
    await name.fill("Edited saved form");
    await call.release();
    await settle(page);

    await page.keyboard.press("Meta+1");
    await expect(page.getByTestId("grid-pane")).toBeVisible();
    await page.getByRole("tab", { name: "Form" }).click();
    await expect(picker).toHaveValue(savedId);
    await expect(name).toHaveValue("Edited saved form");
    expect(errors).toEqual([]);
  });

  test("a failed field stays retryable after another field saves", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "save recovery pass runs once");
    const errors = await boot(page);
    await openInspector(page);
    const inspector = page.getByTestId("inspector");
    const status = inspector.locator(".save-status");
    const name = inspector.getByRole("textbox", { name: "Name", exact: true }).first();
    const notes = inspector.locator('.record-form textarea[aria-label="Notes"]');
    await page.evaluate(async () => {
      const { api, SlabError } = (await import("/src/api.ts")) as typeof import(
        "../src/api"
      );
      const original = api.updateRow;
      Reflect.set(api, "updateRow", async () => {
        Reflect.set(api, "updateRow", original);
        throw new SlabError("SLAB_E_INTERNAL", "The record could not be saved.");
      });
    });

    await name.fill("Retried client name");
    await name.press("Tab");
    await expect(status).toContainText("Not saved");
    await notes.fill("Saved alongside a failed name.");
    await notes.press("Tab");
    await expect(status).toContainText("Not saved");
    await status.getByRole("button", { name: "Retry" }).click();
    await expect(status).toHaveText("Saved");
    await expect(inspector.locator(".record-heading h2")).toHaveText("Retried client name");
    expect(errors).toEqual([]);
  });

  test("an older select save that fails late offers no stale retry", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "save ordering pass runs once");
    const errors = await boot(page, { fixture: "bulk" });
    await openInspector(page);
    const inspector = page.getByTestId("inspector");
    const status = inspector.locator(".save-status");
    const select = inspector.getByRole("combobox", { name: "Status", exact: true });
    await page.evaluate(async () => {
      const { api, SlabError } = (await import("/src/api.ts")) as typeof import(
        "../src/api"
      );
      const original = api.updateRow;
      Reflect.set(api, "updateRow", async () => {
        Reflect.set(api, "updateRow", original);
        await new Promise<void>((resolve) => {
          window.__slabTestReleaseFixtureCall = resolve;
        });
        throw new SlabError("SLAB_E_INTERNAL", "The record could not be saved.");
      });
    });

    await select.selectOption("Paid");
    await page.waitForFunction(() => Boolean(window.__slabTestReleaseFixtureCall));
    await select.selectOption("Overdue");
    await expect(status).toHaveText("Saved");
    await page.evaluate(() => window.__slabTestReleaseFixtureCall?.());
    await settle(page);
    await expect(status).toHaveText("Saved");
    await expect(select).toHaveValue("Overdue");
    expect(errors).toEqual([]);
  });

  test("a recent-path storage failure still opens the workspace", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "recent path pass runs once");
    const errors = await boot(page);
    const result = await page.evaluate(async () => {
      const { useStore } = (await import("/src/store.ts")) as typeof import(
        "../src/store"
      );
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key === "slabbase.recent") throw new DOMException("full", "QuotaExceededError");
        setItem.call(this, key, value);
      };
      try {
        const opened = await useStore.getState().openWorkspace("/Users/test/Studio.slab");
        return { opened, busy: useStore.getState().busy };
      } finally {
        Storage.prototype.setItem = setItem;
      }
    });
    expect(result).toEqual({ opened: true, busy: false });
    await expect(page.getByTestId("grid-pane")).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test.describe("grid query edge cases", () => {
  test("a right-click on another row keeps the open record", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "context menu pass runs once");
    const errors = await boot(page);
    await openInspector(page);
    const heading = page.getByTestId("inspector").locator(".record-heading h2");
    const title = (await heading.textContent()) ?? "";
    await page.locator('[data-testid="grid-row"]').nth(2).click({ button: "right" });
    await expect(heading).toHaveText(title);
    await page.keyboard.press("Escape");
    await expect(heading).toHaveText(title);
    expect(errors).toEqual([]);
  });

  test("a filter with a leading space matches like the trimmed text", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "filter trim pass runs once");
    const errors = await boot(page);
    await page.locator(".table-filter input").fill(" Hiraya");
    const rows = page.locator('[data-testid="grid-row"]');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Hiraya Ceramics");
    expect(errors).toEqual([]);
  });

  test("sorting while a filter is pending keeps the typed text", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "filter draft pass runs once");
    const errors = await boot(page);
    const filter = page.locator(".table-filter input");
    await filter.fill("Hiraya");
    await page.locator('.grid-head-cell[data-column="Name"]').click();
    await expect(filter).toHaveValue("Hiraya");
    await expect(page.locator('[data-testid="grid-row"]')).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("the first filterable column replaces the id fallback", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "filter column pass runs once");
    const errors = await boot(page, { fixture: "stress" });
    await page.evaluate(async () => {
      const { useStore } = (await import("/src/store.ts")) as typeof import(
        "../src/store"
      );
      const store = useStore.getState();
      const created = await store.createTable({
        name: "Derived",
        columns: [
          { name: "Twice", ty: { kind: "formula", expression: "2 * 2" }, required: false, unique: false, default: null },
        ],
      });
      if (!created) throw new Error("fixture table was not created");
      const added = await useStore.getState().addColumn("Derived", {
        name: "Label",
        ty: { kind: "text" },
        required: false,
        unique: false,
        default: null,
      });
      if (!added) throw new Error("fixture column was not added");
    });
    await expect(page.locator(".table-filter input")).toHaveAttribute(
      "placeholder",
      "Search Label…",
    );
    expect(errors).toEqual([]);
  });

  test("a schema refresh with the same sort keeps the active cell", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "sort identity pass runs once");
    const errors = await boot(page);
    await page.locator('.grid-head-cell[data-column="Name"]').click();
    const cell = page.locator(
      '[data-testid="grid-row"][data-record-id="2"] .grid-cell[aria-colindex="3"]',
    );
    await cell.click();
    await expect(cell).toHaveClass(/\bfocused\b/);
    await page.evaluate(async () => {
      const { useStore } = (await import("/src/store.ts")) as typeof import(
        "../src/store"
      );
      const state = useStore.getState();
      const layout = state.schema?.layouts.find((item) => item.table === state.activeTable);
      if (!layout || !(await state.saveLayout(layout))) throw new Error("layout not saved");
    });
    await settle(page);
    await expect(cell).toHaveClass(/\bfocused\b/);
    expect(errors).toEqual([]);
  });

  test("a filtered count stays exact after the next page loads", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "filtered count pass runs once");
    const errors = await boot(page, { fixture: "bulk" });
    const status = page.getByTestId("status-bar");
    await page.locator(".table-filter input").fill("INV-0");
    await expect(status).toContainText("9,999 matches");
    await page.getByTestId("grid-scroll").evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const { useStore } = (await import("/src/store.ts")) as typeof import(
            "../src/store"
          );
          return useStore.getState().rows.length;
        }),
      )
      .toBeGreaterThan(200);
    await expect(status).toContainText("9,999 matches");
    expect(errors).toEqual([]);
  });
});

test.describe("audit log edge cases", () => {
  test("closing the audit log while undo reloads it keeps it closed", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "audit close pass runs once");
    const errors = await boot(page);
    await createNamedRecord(page, "Audit close probe");
    await page.keyboard.press("Meta+4");
    const drawer = page.getByTestId("audit-drawer");
    await expect(drawer).toBeVisible();
    await expect(drawer.locator(".drawer-footer")).toHaveText("Every change is recorded here.");

    const call = await pauseFixtureCall(page, "auditEntries");
    await drawer.getByRole("button", { name: "Undo" }).click();
    await call.started();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await call.release();
    await settle(page);
    await expect(drawer).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("older audit entries keep paging after new changes arrive", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "audit paging pass runs once");
    const errors = await boot(page);
    await page.evaluate(async () => {
      const { api } = (await import("/src/api.ts")) as typeof import("../src/api");
      const original = api.auditEntries;
      const [template] = await original(1, 0);
      if (!template) throw new Error("fixture has no audit entries");
      Reflect.set(window, "__auditTotal", 130);
      Reflect.set(api, "auditEntries", async (limit = 100, offset = 0) => {
        const total = Number(Reflect.get(window, "__auditTotal"));
        const count = Math.max(0, Math.min(limit, total - offset));
        return Array.from({ length: count }, (_, index) => ({
          ...template,
          id: total - offset - index,
          summary: `Entry ${total - offset - index}`,
        }));
      });
    });

    await page.keyboard.press("Meta+4");
    const drawer = page.getByTestId("audit-drawer");
    await expect(drawer.locator(".audit-entry")).toHaveCount(100);
    // A whole page of new changes lands while the drawer is open.
    await page.evaluate(() => Reflect.set(window, "__auditTotal", 230));
    await drawer.getByRole("button", { name: "Show Older Entries" }).click();
    await expect(drawer.locator(".audit-entry")).toHaveCount(130);
    await expect(drawer.getByText("Entry 1", { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test.describe("width and zoom", () => {
  test("the compact contract starts at exactly 800px", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "compact boundary pass runs once");
    await page.setViewportSize({ width: 800, height: 840 });
    const errors = await boot(page);
    await page.keyboard.press("Meta+2");
    await expect(page.getByTestId("compact-view-notice")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("an empty workspace shows the compact notice for Schema", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "compact empty pass runs once");
    await page.setViewportSize({ width: 390, height: 844 });
    const errors = await boot(page, { fixture: "empty" });
    await page.keyboard.press("Meta+3");
    const notice = page.getByTestId("compact-view-notice");
    await expect(notice).toBeVisible();
    await notice.getByRole("button", { name: "Back to Table" }).click();
    await expect(page.getByTestId("empty-workspace")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("app zoom applies the compact layout at the effective width", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "zoom layout pass runs once");
    await page.setViewportSize({ width: 1080, height: 840 });
    await page.addInitScript(() => window.localStorage.setItem("slabbase.zoom.v1", "1.5"));
    const errors = await boot(page);
    await expect(page.getByRole("tablist", { name: "Workspace view" })).toBeHidden();
    await expect(page.getByRole("button", { name: "More table actions" })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a zoomed compact record sheet stays inside the window", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "zoom layout pass runs once");
    await page.setViewportSize({ width: 1080, height: 840 });
    await page.addInitScript(() => window.localStorage.setItem("slabbase.zoom.v1", "1.5"));
    const errors = await boot(page);
    await page.getByTestId("grid-row").first().click();
    const box = await page.locator(".record-panel").boundingBox();
    if (!box) throw new Error("record sheet is not laid out");
    expect(box.x).toBeCloseTo(36, 0);
    expect(box.x + box.width).toBeCloseTo(1080, 0);
    expect(errors).toEqual([]);
  });

  test("the INDEX label stays above the index checkboxes at narrow widths", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1024, "schema header pass runs at 1024");
    const errors = await boot(page);
    await page.keyboard.press("Meta+3");
    const label = page.locator(".manage-column-head span").nth(3);
    const check = page.locator(".manage-row .inline-check").first();
    await expect(label).toHaveText("Index");
    const [labelBox, checkBox] = await Promise.all([label.boundingBox(), check.boundingBox()]);
    if (!labelBox || !checkBox) throw new Error("schema header is not laid out");
    expect(
      Math.abs(labelBox.x + labelBox.width / 2 - (checkBox.x + checkBox.width / 2)),
    ).toBeLessThan(4);
    expect(errors).toEqual([]);
  });
});

test.describe("names, focus, and borders", () => {
  test("the empty-workspace form button names its action", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "sidebar name pass runs once");
    const errors = await boot(page, { fixture: "empty" });
    await expect(page.getByRole("button", { name: "Create a table first" })).toBeVisible();
    await expect(page.getByRole("button", { name: "New form" })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("the palette keeps a valid active option when results shrink", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "palette index pass runs once");
    const errors = await boot(page);
    await page.evaluate(async () => {
      const { api } = (await import("/src/api.ts")) as typeof import("../src/api");
      let calls = 0;
      const hit = (row: number) => ({ table: "Clients", row_id: row, snippet: `Probe ${row}`, rank: 0 });
      Reflect.set(api, "search", async () => {
        calls += 1;
        if (calls === 1) return Array.from({ length: 8 }, (_, index) => hit(index + 1));
        await new Promise<void>((resolve) => {
          window.__slabTestReleaseFixtureCall = resolve;
        });
        return [hit(1)];
      });
    });

    await page.keyboard.press("Meta+k");
    const palette = page.getByTestId("command-palette");
    const input = palette.getByRole("combobox");
    await input.fill("zzq");
    await expect(palette.getByRole("option")).toHaveCount(8);
    await input.press("x");
    await page.waitForFunction(() => Boolean(window.__slabTestReleaseFixtureCall));
    await input.press("ArrowUp");
    await page.evaluate(() => window.__slabTestReleaseFixtureCall?.());
    await expect(palette.getByRole("option")).toHaveCount(1);
    const active = await input.getAttribute("aria-activedescendant");
    await expect(page.locator(`[id="${active}"]`)).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("Escape closes the palette over an open menu", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "menu escape pass runs once");
    const errors = await boot(page);
    await page.getByTestId("workspace-switcher").click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Meta+k");
    const palette = page.getByTestId("command-palette");
    await expect(palette).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("the schema title shows the field hover border", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "schema border pass runs once");
    const errors = await boot(page);
    await page.keyboard.press("Meta+3");
    const name = page.locator(".manage-name").first();
    const title = page.locator(".manage-title-input");
    await name.hover();
    await page.waitForTimeout(200);
    const fieldHover = await name.evaluate((element) => getComputedStyle(element).borderTopColor);
    await title.hover();
    await expect(title).toHaveCSS("border-top-color", fieldHover);
    expect(errors).toEqual([]);
  });
});

test.describe("refresh and save ordering", () => {
  test("undo that restores an earlier row keeps the active cell on its record", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "active record pass runs once");
    const errors = await boot(page);
    const inspector = page.getByTestId("inspector");
    const rows = page.getByTestId("grid-row");
    await openInspector(page);
    page.once("dialog", (dialog) => void dialog.accept());
    await inspector.getByRole("button", { name: "Delete record" }).click();
    await expect(page.getByTestId("toast")).toContainText("Record deleted");

    await rows.nth(1).click();
    const id = (await inspector.locator(".record-id").textContent())?.replace("#", "");
    const grid = page.getByTestId("grid-scroll");
    await expect(grid).toHaveAttribute("aria-activedescendant", new RegExp(`^grid-cell-${id}-`));
    await runHistoryAction(page, "undo");
    await expect(page.getByTestId("toast")).toContainText("Undid change");
    await expect(rows).toHaveCount(3);
    await expect(grid).toHaveAttribute("aria-activedescendant", new RegExp(`^grid-cell-${id}-`));
    expect(errors).toEqual([]);
  });

  test("refocusing the grid after deleting its active record picks a new cell", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "active record pass runs once");
    const errors = await boot(page);
    await openInspector(page);
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByTestId("inspector").getByRole("button", { name: "Delete record" }).click();
    await expect(page.getByTestId("toast")).toContainText("Record deleted");
    const grid = page.getByTestId("grid-scroll");
    await grid.focus();
    await expect(grid).toHaveAttribute("aria-activedescendant", /^grid-cell-\d+-0$/);
    expect(errors).toEqual([]);
  });

  test("Enter still edits after an undo removes the focused grid's active record", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "active record pass runs once");
    const errors = await boot(page);
    const name = "Undo focus probe";
    await createNamedRecord(page, name);
    const grid = page.getByTestId("grid-scroll");
    const row = page.getByTestId("grid-row").filter({ hasText: name });
    await row.locator('[role="gridcell"]').first().click();
    await expect(grid).toHaveAttribute("aria-activedescendant", /^grid-cell-\d+-0$/);
    await expect(grid).toBeFocused();

    await page.keyboard.press("Meta+z");
    await expect(page.getByTestId("toast")).toContainText(/Undid change|Undone/);
    await expect(row).toHaveCount(0);
    await expect(grid).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(grid.locator('[role="gridcell"] input')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a scrolled grid replaces a removed active record with a visible row", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "active record pass runs once");
    const errors = await boot(page, { fixture: "bulk" });
    const grid = page.getByTestId("grid-scroll");
    await grid.evaluate((element) => {
      element.scrollTop = 60 * 40;
    });
    await settle(page);
    const cell = grid.locator('[role="gridcell"][aria-colindex="2"]').nth(10);
    await cell.click();
    await expect(grid).toBeFocused();
    const id = Number((await cell.getAttribute("id"))?.split("-")[2]);
    await page.evaluate(async (target) => {
      const { useStore } = (await import("/src/store.ts")) as typeof import("../src/store");
      await useStore.getState().deleteRecord(target);
    }, id);
    await expect(grid.locator(`#grid-cell-${id}-0`)).toHaveCount(0);
    await expect(grid).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(grid.locator('[role="gridcell"] input')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a new filter shows no count until its own page lands", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "filtered total pass runs once");
    const errors = await boot(page);
    const status = page.getByTestId("status-bar");
    const filter = page.locator(".table-filter input");
    await filter.fill("Hiraya");
    await expect(status).toContainText("1 match");

    const pending = await pauseFixtureCall(page, "pageRows");
    await filter.fill("Studio");
    await pending.started();
    await expect(status).toContainText("Filtering…");
    await expect(status).not.toContainText("1 match");
    await pending.release();
    await expect(status).toContainText(/\d+ match/);

    const failing = await pauseFixtureCall(page, "pageRows", "SLAB_E_INTERNAL");
    await filter.fill("Northlight");
    await failing.started();
    await failing.release();
    await expect(page.getByText("Couldn't refresh records.", { exact: false })).toBeVisible();
    await expect(status).not.toContainText("match");
    expect(errors).toEqual([]);
  });

  test("the palette offers redo after undoing the first table", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "palette history pass runs once");
    const errors = await boot(page, { fixture: "empty" });
    await page.evaluate(async () => {
      const { useStore } = (await import("/src/store.ts")) as typeof import("../src/store");
      await useStore.getState().createTable({ name: "Notes", columns: [] });
    });
    await expect(page.getByTestId("empty-workspace")).toBeHidden();
    await runHistoryAction(page, "undo");
    await expect(page.getByTestId("empty-workspace")).toBeVisible();
    await page.keyboard.press("Meta+k");
    await expect(page.getByRole("option", { name: /Redo last change/ })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a save started before reselecting a record cannot claim a newer save", async ({
    page,
  }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "save ordering pass runs once");
    const errors = await boot(page, { fixture: "bulk" });
    await openInspector(page);
    const inspector = page.getByTestId("inspector");
    const status = inspector.locator(".save-status");
    const select = inspector.getByRole("combobox", { name: "Status", exact: true });
    const rows = page.getByTestId("grid-row");
    const heading = inspector.locator(".record-id");
    const first = await heading.textContent();
    await page.evaluate(async () => {
      const { api, SlabError } = (await import("/src/api.ts")) as typeof import(
        "../src/api"
      );
      const original = api.updateRow;
      Reflect.set(api, "updateRow", async () => {
        Reflect.set(api, "updateRow", original);
        await new Promise<void>((resolve) => {
          window.__slabTestReleaseFixtureCall = resolve;
        });
        throw new SlabError("SLAB_E_INTERNAL", "The record could not be saved.");
      });
    });

    await select.selectOption("Paid");
    await page.waitForFunction(() => Boolean(window.__slabTestReleaseFixtureCall));
    await rows.nth(1).click();
    await expect(heading).not.toHaveText(first ?? "");
    await rows.first().click();
    await expect(heading).toHaveText(first ?? "");
    await select.selectOption("Overdue");
    await expect(status).toHaveText("Saved");
    await page.evaluate(() => window.__slabTestReleaseFixtureCall?.());
    await settle(page);
    await expect(status).toHaveText("Saved");
    expect(errors).toEqual([]);
  });

  test("a field's new save replaces its old failure", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "save recovery pass runs once");
    const errors = await boot(page);
    await openInspector(page);
    const inspector = page.getByTestId("inspector");
    const status = inspector.locator(".save-status");
    const name = inspector.getByRole("textbox", { name: "Name", exact: true }).first();
    const notes = inspector.locator('.record-form textarea[aria-label="Notes"]');
    await page.evaluate(async () => {
      const { api, SlabError } = (await import("/src/api.ts")) as typeof import(
        "../src/api"
      );
      const original = api.updateRow;
      Reflect.set(api, "updateRow", async () => {
        Reflect.set(api, "updateRow", original);
        throw new SlabError("SLAB_E_INTERNAL", "The record could not be saved.");
      });
    });

    await name.fill("First try");
    await name.press("Tab");
    await expect(status).toContainText("Not saved");
    const call = await pauseFixtureCall(page, "updateRow");
    await name.fill("Second try");
    await name.press("Tab");
    await call.started();
    await notes.fill("Saved while the name is pending.");
    await notes.press("Tab");
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const { useStore } = (await import("/src/store.ts")) as typeof import(
            "../src/store"
          );
          return JSON.stringify(useStore.getState().bundle?.record.values["Notes"]);
        }),
      )
      .toContain("Saved while the name is pending.");
    await expect(status).toHaveText("Saving…");
    await call.release();
    await expect(status).toHaveText("Saved");
    await expect(inspector.locator(".record-heading h2")).toHaveText("Second try");
    expect(errors).toEqual([]);
  });

  test("a failed reload after clearing a filter drops the filtered total", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "filtered total pass runs once");
    const errors = await boot(page);
    const status = page.getByTestId("status-bar");
    const unfiltered = (await status.textContent())?.match(/\d[\d,]* rows?/)?.[0] ?? "";
    expect(unfiltered).not.toBe("");
    const filter = page.locator(".table-filter input");
    await filter.fill("Hiraya");
    await expect(status).toContainText("1 match");
    await page.evaluate(async () => {
      const { api, SlabError } = (await import("/src/api.ts")) as typeof import(
        "../src/api"
      );
      const original = api.pageRows;
      Reflect.set(api, "pageRows", async () => {
        Reflect.set(api, "pageRows", original);
        throw new SlabError("SLAB_E_INTERNAL", "The page could not be read.");
      });
    });
    await filter.press("Escape");
    await expect(page.getByText("Couldn't refresh records.", { exact: false })).toBeVisible();
    await expect(status).toContainText(unfiltered);
    expect(errors).toEqual([]);
  });

  test("an older audit reload cannot replace a newer one", async ({ page }) => {
    const width = page.viewportSize()?.width ?? 0;
    test.skip(width !== 1440, "audit reload pass runs once");
    const errors = await boot(page);
    await createNamedRecord(page, "Overlap one");
    await createNamedRecord(page, "Overlap two");
    await page.keyboard.press("Meta+4");
    const drawer = page.getByTestId("audit-drawer");
    await expect(drawer).toBeVisible();
    // The first reload answers last, with a page that predates the newest entry.
    await page.evaluate(async () => {
      const { api } = (await import("/src/api.ts")) as typeof import("../src/api");
      const original = api.auditEntries;
      Reflect.set(api, "auditEntries", async (...args: Parameters<typeof original>) => {
        Reflect.set(api, "auditEntries", original);
        const entries = await original(...args);
        await new Promise<void>((resolve) => {
          window.__slabTestReleaseFixtureCall = resolve;
        });
        return entries.slice(1);
      });
    });

    await drawer.getByRole("button", { name: "Undo" }).click();
    await page.waitForFunction(() => Boolean(window.__slabTestReleaseFixtureCall));
    await drawer.getByRole("button", { name: "Undo" }).click();
    await settle(page);
    const entries = drawer.locator(".audit-entry");
    const newest = await entries.first().textContent();
    const count = await entries.count();
    await page.evaluate(() => window.__slabTestReleaseFixtureCall?.());
    await settle(page);
    await expect(entries).toHaveCount(count);
    await expect(entries.first()).toHaveText(newest ?? "");
    expect(errors).toEqual([]);
  });
});

test.describe("workspace refinements", () => {
  test.beforeEach(async ({ page }) => {
    test.skip(page.viewportSize()?.width !== 1440, "workflow checks use the docked layout");
    await boot(page);
  });

  test("Escape cancels grid and inspector writes and Enter restores grid focus", async ({ page }) => {
    const cell = page.locator('.grid-cell[data-column="Name"]').first();
    await cell.dblclick();
    await cell.locator("input").fill("Ignore me");
    await page.keyboard.press("Escape");
    await expect(cell).toHaveText("Northlight Studio");
    await expect(page.getByTestId("grid-scroll")).toBeFocused();
    await cell.click();
    const name = page.getByTestId("inspector").getByLabel("Name", { exact: true }).first();
    await name.fill("Another name");
    await name.press("Escape");
    await expect(name).toHaveValue("Northlight Studio");
    await expect(cell).toHaveText("Northlight Studio");
    await cell.dblclick();
    await cell.locator("input").fill("Saved edit");
    await page.keyboard.press("Enter");
    await expect(cell).toHaveText("Saved edit");
    await expect(page.getByTestId("grid-scroll")).toBeFocused();
  });

  test("record drafts survive switching views and tables until cancelled", async ({ page }) => {
    const create = page.getByTestId("sub-toolbar").getByRole("button", { name: "+ New Record" });
    await create.click();
    const name = page.getByTestId("inspector").getByLabel("Name", { exact: true }).first();
    await name.fill("Draft Studio");
    await page.getByRole("tab", { name: "Form" }).click();
    await page.getByRole("tab", { name: "Table" }).click();
    await expect(name).toHaveValue("Draft Studio");
    await selectTable(page, "Invoices");
    await selectTable(page, "Clients");
    await expect(name).toHaveValue("Draft Studio");
    await page.locator(".record-footer button").first().click();
    await create.click();
    await expect(name).toHaveValue("");
    await expect(name).toBeFocused();
  });

  test("one undo restores a removed form item without undoing data", async ({ page }) => {
    const cell = page.locator('.grid-cell[data-column="Name"]').first();
    await cell.dblclick();
    await cell.locator("input").fill("Studio West");
    await page.keyboard.press("Enter");
    await expect(cell).toHaveText("Studio West");
    await page.getByRole("tab", { name: "Form" }).click();
    const items = page.locator(".studio-item");
    await items.nth(1).click();
    await page.getByText("Remove Item", { exact: true }).click();
    await expect(items).toHaveCount(7);
    await page.keyboard.press("Meta+z");
    await expect(items).toHaveCount(8);
    await page.keyboard.press("Meta+Shift+z");
    await expect(items).toHaveCount(7);
    await page.getByRole("tab", { name: "Table" }).click();
    await expect(cell).toHaveText("Studio West");
  });

  test("search never activates the previous term", async ({ page }) => {
    await page.getByTestId("search-trigger").click();
    const q = page.getByLabel("Search records and commands");
    await q.fill("Northlight");
    await expect(page.getByRole("option", { name: /Northlight Studio/ })).toBeVisible();
    const pending = await pauseFixtureCall(page, "search");
    await q.fill("Hiraya");
    await pending.started();
    await q.press("Enter");
    await expect(q).toBeFocused();
    await pending.release();
    await expect(page.getByRole("option", { name: /Hiraya Ceramics/ })).toBeVisible();
    await q.fill("Projects");
    await expect(page.getByRole("option", { name: /Go to Projects/ })).toBeVisible();
  });

  test("relationship fields search labels and reject fractional IDs", async ({ page }) => {
    await selectTable(page, "Line Items");
    await page.getByTestId("sub-toolbar").getByRole("button", { name: "+ New Record" }).click();
    const invoice = page.getByRole("combobox", { name: "Invoice", exact: true });
    await expect(invoice).toHaveValue("");
    await invoice.fill("1.9");
    await invoice.press("Tab");
    await expect(invoice).toHaveValue("1.9");
    await expect(page.getByRole("button", { name: "Create Record" })).toBeDisabled();
    await invoice.fill("INV-2026-002");
    await page.getByRole("option", { name: /INV-2026-002/ }).click();
    await expect(invoice).toHaveValue(/INV-2026-002.*#2/);
  });

  test("keyboard navigation keeps the whole active cell in view", async ({ page }) => {
    await selectTable(page, "Invoices");
    const grid = page.getByTestId("grid-scroll");
    await grid.focus();
    for (let i = 0; i < 9; i++) await page.keyboard.press("ArrowRight");
    await expect.poll(() => grid.evaluate((el) => {
      const cell = el.querySelector(".grid-cell.focused")?.getBoundingClientRect();
      return !!cell && cell.right <= el.getBoundingClientRect().right + 1;
    })).toBe(true);
  });

  test("integrity starts unchecked and print changes invalidate proof", async ({ page }) => {
    await page.getByRole("button", { name: "Check Integrity" }).click();
    await expect(page.getByText("Integrity OK", { exact: true })).toBeVisible();
    await page.locator(".integrity-popover button").first().click();
    await page.locator('.grid-cell[data-column="Name"]').first().click();
    await expect(page.getByTestId("inspector")).toBeVisible();
    await page.getByRole("button", { name: "Print or Export PDF" }).click();
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(page.locator("iframe")).toHaveCount(1);
    await page.getByRole("button", { name: "Table", exact: true }).click();
    await expect(page.locator("iframe")).toHaveCount(0);
    await expect(page.locator(".print-note")).toContainText("25,000");
  });
});

test.describe("native workbench", () => {
  test.beforeEach(async ({ page }) => {
    test.skip(page.viewportSize()?.width !== 1440, "desktop tools");
    await boot(page);
  });

  test("column edges resize without sorting and reset on double click", async ({ page }) => {
    const header = page.locator('.column-header[data-column="Name"]');
    const start = (await header.boundingBox())!;
    const grip = header.locator(".column-grip");
    await expect(grip).toBeVisible();
    await grip.hover();
    await page.mouse.down();
    await page.mouse.move(start.x + start.width + 64, start.y + 12);
    await page.mouse.up();
    await expect(header).toHaveAttribute("aria-sort", "none");
    expect((await header.boundingBox())!.width).toBeGreaterThan(start.width + 50);
    await grip.dblclick();
    expect((await header.boundingBox())!.width).toBeCloseTo(start.width, 0);
  });

  test("studio preview shows record data and arrows nudge the design", async ({ page }) => {
    await page.getByRole("tab", { name: "Form" }).click();
    const item = page.locator(".studio-item").nth(1);
    await item.click();
    const y = page.locator(".inspector-grid input").nth(1);
    const start = Number(await y.inputValue());
    await item.press("ArrowDown");
    await expect(y).toHaveValue(String(start + 1));
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(page.locator(".canvas")).toContainText("Northlight Studio");
    await expect(page.locator(".canvas")).toContainText("Identity refresh");
    await page.getByRole("button", { name: "Design", exact: true }).click();
    await expect(y).toHaveValue(String(start + 1));
  });

  test("schema keyboard and pointer targets agree", async ({ page }) => {
    await page.getByRole("tab", { name: "Schema" }).click();
    const node = page.locator(".schema-node").filter({ hasText: "Invoices" });
    await node.click();
    await expect(page.locator(".manage-relation-row.linked")).toHaveCount(3);
    await page.getByTestId("search-trigger").click();
    await expect(page.getByRole("option", { name: /Add column to Invoices/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Zoom in graph" }).click();
    await expect(page.locator(".schema-map")).toHaveAttribute("data-scale", "1.2");
    await page.getByRole("button", { name: "Fit graph" }).click();
    const top = () => node.evaluate((el) => parseFloat(el.style.top));
    const original = await top();
    const box = (await node.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 20, box.y + 65, { steps: 5 });
    await page.mouse.up();
    await expect.poll(top).toBeGreaterThan(original + 40);
    const moved = await top();
    await page.getByRole("tab", { name: "Table" }).click();
    await page.getByRole("tab", { name: "Schema" }).click();
    await expect.poll(top).toBeCloseTo(moved, 2);
    await page.getByRole("button", { name: "Arrange", exact: true }).click();
    await expect.poll(top).toBe(original);
  });

  test("import keeps advanced settings out of the initial choice", async ({ page }) => {
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await expect(page.getByText("Batch", { exact: true })).toBeHidden();
    await page.getByText("Advanced", { exact: true }).click();
    await expect(page.getByText("Batch", { exact: true })).toBeVisible();
  });
});

test.describe("verification and recovery", () => {
  test.beforeEach(async ({ page }) => {
    test.skip(page.viewportSize()?.width !== 1440, "run once with fixture IPC");
    await boot(page);
  });

  test("long audit actions keep both history controls inside the drawer", async ({ page }) => {
    const action = "Rename column to " + "A".repeat(60);
    await page.evaluate(async (label) => {
      const { useStore } = await import("/src/store.ts");
      useStore.setState({ undoState: {
        can_undo: true, can_redo: true, undo_label: label, redo_label: label, depth: 3,
      } });
    }, action);
    await page.keyboard.press("Meta+4");
    const bar = page.locator(".audit-actions");
    await expect(bar.getByRole("button", { name: "Undo " + action })).toBeVisible();
    await expect(bar.getByRole("button", { name: "Redo " + action })).toBeVisible();
    expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.evaluate(async () => {
      const { useStore } = await import("/src/store.ts");
      useStore.setState(({ undoState }) => ({ undoState: { ...undoState, redo_label: null, can_redo: false } }));
    });
    const redo = bar.getByRole("button", { name: "Redo", exact: true }).locator("span");
    expect(await redo.evaluate((el) => el.clientWidth >= el.scrollWidth)).toBe(true);
  });

  test("a grid relationship can be cancelled or chosen without opening the inspector", async ({ page }) => {
    await selectTable(page, "Invoices");
    const cell = page.locator('.grid-cell[data-column="Client"]').first();
    await cell.dblclick();
    await cell.locator("input").fill("#2");
    await expect(page.getByRole("option", { name: /Hiraya/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(cell).toHaveText("1");
    await cell.dblclick();
    await page.getByRole("option", { name: /Hiraya/ }).click();
    await expect(cell).toHaveText("2");
    await cell.dblclick();
    await expect(page.getByRole("option", { name: /Northlight/ })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(cell).toHaveText("2");
    await settle(page);
    await expect(page.getByTestId("inspector")).toBeHidden();
    await expect(page.getByTestId("grid-scroll")).toBeFocused();
  });

  test("CSV changes after validation require another preview", async ({ page }) => {
    await mockImport(page);
    const apply = await validatedImport(page);
    await page.getByLabel("Delimiter").fill("|");
    await expect(apply).toHaveCount(0);
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(apply).toBeDisabled();
    const call = await pauseFixtureCall(page, "previewImport");
    await page.getByRole("button", { name: "Preview" }).click();
    await call.started();
    await page.getByRole("button", { name: "Close import dialog" }).click();
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await call.release();
    await settle(page);
    await expect(page.getByRole("button", { name: "Validate rows" })).toHaveCount(0);
  });

  test("a late write cannot erase newer text or label it saved", async ({ page }) => {
    await openInspector(page);
    const name = page.getByTestId("inspector").getByRole("textbox", { name: "Name", exact: true }).first();
    const save = await pauseFixtureCall(page, "updateRow");
    await name.fill("First edit");
    await name.press("Enter");
    await save.started();
    await name.fill("Still typing");
    await save.release();
    await expect(page.locator(".grid-row").first()).toContainText("First edit");
    await settle(page);
    await expect(name).toHaveValue("Still typing");
    await expect(page.locator(".save-status")).not.toContainText("Saved");
    await name.press("Escape");
    await expect(name).toHaveValue("First edit");
  });

  test("a relation can be set by ID, cancelled and reopened by label", async ({ page }) => {
    await selectTable(page, "Invoices");
    await page.locator(".grid-row").first().locator('[data-column="Number"]').click();
    const client = page.getByRole("combobox", { name: "Client", exact: true });
    await expect(client).toHaveValue("Northlight Studio · #1");
    await client.fill("#2");
    await expect(page.getByRole("option", { name: /Hiraya/ })).toBeVisible();
    await client.press("Enter");
    await expect(client).toHaveValue("Hiraya Ceramics · #2");
    await client.fill("Northlight");
    await client.press("Escape");
    await expect(client).toHaveValue("Hiraya Ceramics · #2");
    await expect(page.locator(".grid-row").first().locator('[data-column="Client"]')).toHaveText("2");
  });

  test("a compact draft traps Tab and restores its values and focus", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "+ New Record" }).click();
    const draft = page.getByTestId("inspector");
    const name = draft.getByRole("textbox", { name: "Name", exact: true });
    await expect(name).toBeFocused();
    await name.fill("Small workspace");
    const notes = draft.getByRole("textbox", { name: "Notes", exact: true });
    await notes.fill("Keep my place");
    await draft.getByRole("button", { name: "Create Record" }).focus();
    await page.keyboard.press("Tab");
    await expect(draft.getByRole("button", { name: "Cancel" }).first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(draft).toBeHidden();
    await openInspector(page);
    await expect(draft.getByRole("heading", { name: "Northlight Studio" })).toBeVisible();
    await draft.getByRole("button", { name: "Close inspector" }).click();
    await page.getByRole("button", { name: "+ New Record" }).click();
    await settle(page);
    await expect(notes).toBeFocused();
    await expect(name).toHaveValue("Small workspace");
  });

  test("save confirmation clears on edit and delayed proof cannot replace new scope", async ({ page }) => {
    await page.locator(".grid-row").first().locator('[data-column="Name"]').click();
    const name = page.getByTestId("inspector").getByLabel("Name", { exact: true }).first();
    await name.fill("Studio A");
    await name.press("Enter");
    await expect(page.locator(".save-status")).toContainText("Saved");
    await name.fill("Studio B");
    await expect(page.locator(".save-status")).not.toContainText("Saved");
    await name.press("Escape");
    await page.getByRole("button", { name: "Print or Export PDF" }).click();
    const call = await pauseFixtureCall(page, "renderFormHtml");
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await call.started();
    await page.getByRole("button", { name: "Table", exact: true }).click();
    await call.release();
    await expect(page.locator(".print-note")).toContainText("3 rows");
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(page.locator("iframe")).toHaveAttribute("srcdoc", /Fixture table preview/);
  });
});

test.describe("motion and polish", () => {
  test.beforeEach(async ({ page }) => {
    test.skip(page.viewportSize()?.width !== 1440, "motion checks run at the laptop size");
    await boot(page);
  });

  for (const reducedMotion of ["reduce", "no-preference"] as const) {
    test(`dismissal fades the scrim and releases focus (${reducedMotion})`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion });
      const trigger = page.getByRole("button", { name: "Import", exact: true });
      await trigger.click();
      const sheet = page.getByTestId("import-dialog");
      await expect(sheet).toBeVisible();
      const exit = await sheet.evaluate(async (panel) => {
        const scrim = panel.parentElement!;
        await Promise.all([panel, scrim].flatMap(el => el.getAnimations().map(a => a.finished)));
        const snapshot = (el: Element) => {
          const css = getComputedStyle(el, el === scrim ? "::before" : null);
          return { name: css.animationName, duration: css.animationDuration, inert: !!el.closest("[inert]") };
        };
        const closing = new Promise<void>(resolve => {
          const observer = new MutationObserver(() => {
            if (!scrim.classList.contains("is-closing")) return;
            observer.disconnect();
            resolve();
          });
          observer.observe(scrim, { attributes: true });
        });
        const format = panel.querySelector("select")!;
        format.focus();
        const ring = getComputedStyle(format).boxShadow;
        panel.querySelector<HTMLButtonElement>(".modal-header button")!.click();
        await closing;
        return [snapshot(scrim), snapshot(panel), getComputedStyle(format).boxShadow === ring && ring !== "none"];
      });
      const duration = reducedMotion === "reduce" ? "0.04s" : "0.11s";
      expect(exit[2]).toBe(true);
      expect(exit[0]).toEqual({ duration, name: "fade-out", inert: true });
      expect(exit[1]).toEqual({ duration, name: reducedMotion === "reduce" ? "fade-out" : "sheet-out", inert: true });
      await expect(sheet).toHaveCount(0);
      await expect(trigger).toBeFocused();
    });

    test(`toast stays centered through entrance and exit (${reducedMotion})`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion });
      await page.getByRole("button", { name: "Check Integrity" }).click();
      const toast = page.getByTestId("toast");
      await expect(toast).toBeVisible();
      const offset = await toast.evaluate(el => {
        for (const animation of el.getAnimations()) {
          animation.pause();
          animation.currentTime = 20;
        }
        const box = el.getBoundingClientRect();
        return Math.abs(box.left + box.width / 2 - innerWidth / 2);
      });
      expect(offset).toBeLessThan(1);
      await toast.getByRole("button", { name: "Dismiss" }).click();
      await expect(toast).toHaveCount(0);
    });
  }

  test("save feedback keeps the heading still and edited text free of pulses", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await openInspector(page);
    const heading = page.locator(".record-heading");
    const name = page.locator(".form-item input[aria-label=Name]").first();
    await expect(name).toHaveValue("Northlight Studio");
    const width = await heading.evaluate(el => el.offsetWidth);
    await name.fill("Confirmed");
    await name.press("Enter");
    const status = page.locator(".save-status");
    await expect(status).toHaveText("Saved");
    expect(await heading.evaluate(el => el.offsetWidth)).toBe(width);
    await expect(status).toHaveCSS("animation-name", "fade-in");
    await expect(name).toHaveCSS("animation-name", "none");
    await name.fill("New draft");
    await expect(status).toHaveText("");
  });

  test("Escape dismisses only the top popover and restores its trigger", async ({ page }) => {
    const trigger = page.getByTestId("appearance-button");
    await trigger.click();
    await page.keyboard.press("Meta+k");
    await expect(page.getByTestId("command-palette")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
    await expect(page.getByTestId("appearance-popover")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    const integrity = page.locator(".integrity-button");
    await integrity.click();
    await expect(page.locator(".integrity-popover")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".integrity-popover")).toHaveCount(0);
    await expect(integrity).toBeFocused();
  });

  test("rapid reopen cancels the previous exit and keeps the palette usable", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.keyboard.press("Meta+k");
    const input = page.getByLabel("Search records and commands");
    await input.fill("Northlight");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Meta+k");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("");
    await input.fill("Hiraya");
    await expect(page.getByRole("option", { name: /Hiraya Ceramics/ })).toBeVisible();
    await expect(input).toBeFocused();
  });

  test("a narrow resize keeps dimensions on canvas and Escape cancels the drag", async ({ page }) => {
    await page.setViewportSize({ width: 1080, height: 700 });
    await selectTable(page, "Invoices");
    await page.getByRole("tab", { name: "Form" }).click();
    const item = page.locator(".studio-item").nth(1);
    await item.click();
    const initial = await item.evaluate(el => el.offsetWidth);
    const box = (await item.locator(".resize-handle.e").boundingBox())!;
    await page.mouse.move(box.x + 3, box.y + 3);
    await page.mouse.down();
    await page.mouse.move(box.x - 100, box.y + 3, { steps: 5 });
    const tag = page.locator(".resize-guide-box span");
    await expect(tag).toHaveText("1 × 2");
    expect((await tag.boundingBox())!.x).toBeGreaterThanOrEqual((await page.locator(".canvas").boundingBox())!.x);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(tag).toHaveCount(0);
    expect(await item.evaluate(el => el.offsetWidth)).toBe(initial);
  });

  test("a changed computed amount lights once, switching records never lights it", async ({ page }) => {
    await selectTable(page, "Invoices");
    const numbers = page.locator('.grid-cell[data-column="Number"]');
    await numbers.first().click();
    const total = page.locator(".form-item").filter({ hasText: "Total" }).locator(".field-value").last();
    await expect(total).toHaveText("21866.50");
    await page.evaluate(async () => {
      const { useStore } = await import("/src/store.ts");
      document.addEventListener("animationstart", event => {
        const el = event.target as HTMLElement;
        if (el.matches(".calculation-flash")) {
          document.body.dataset.changes = (document.body.dataset.changes ?? "") + el.parentElement?.textContent;
        }
      });
      const bundle = useStore.getState().bundle!;
      const record = bundle.record;
      const values = { ...record.values, Total: { Currency: { currency: "USD", amount: "23382.00" } } };
      useStore.setState({ bundle: { ...bundle, record: { ...record, values } } });
    });
    await expect(page.locator("body")).toHaveAttribute("data-changes", "23382.00");
    await expect(page.locator(".calculation-flash")).toHaveCount(0);
    const changes = await page.locator("body").getAttribute("data-changes");
    const read = await pauseFixtureCall(page, "readRecord");
    await numbers.nth(1).click();
    await read.started();
    await expect(page.getByTestId("inspector")).toContainText("Loading record");
    await expect(total).toHaveCount(0);
    await read.release();
    await expect(total).toBeVisible();
    await page.locator(".record-form").evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))).then(() => {}));
    expect(await page.locator("body").getAttribute("data-changes")).toBe(changes);
  });

  test("resize guide tracks the pointer and fades after one committed drag", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.getByRole("tab", { name: "Form" }).click();
    const item = page.locator(".studio-item").nth(1);
    await item.click();
    const handle = item.locator(".resize-handle.e");
    const box = (await handle.boundingBox())!;
    const initial = await item.evaluate(el => el.offsetWidth);
    const guide = page.locator(".resize-guide-box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 90, box.y, { steps: 5 });
    await expect(guide).toBeVisible();
    const width = await guide.evaluate(el => el.offsetWidth);
    expect(width).toBeLessThan(initial);
    expect(await item.evaluate(el => el.offsetWidth)).toBe(width);
    await page.mouse.up();
    await expect(guide).toHaveCount(0);
    expect(await item.evaluate(el => el.offsetWidth)).toBe(width);
    await page.keyboard.press("Meta+z");
    await expect.poll(() => item.evaluate(el => el.offsetWidth)).toBe(initial);
  });
});

test.describe("record and form continuity", () => {
  test.beforeEach(async ({ page }) => {
    test.skip(page.viewportSize()?.width !== 1440, "run once at laptop size");
    await boot(page);
  });

  const draft = async (page: Page) => {
    await page.getByRole("button", { name: "+ New Record" }).click();
    await page.getByTestId("inspector").getByLabel("Name", { exact: true }).first().fill("Draft Studio");
    return page.getByRole("button", { name: "Create Record" });
  };

  test("a pending insert stays locked across table switches", async ({ page }) => {
    const create = await draft(page);
    const write = await pauseFixtureCall(page, "insertRow");
    await create.click();
    await write.started();
    await selectTable(page, "Invoices");
    await selectTable(page, "Clients");
    await expect(page.getByTestId("inspector").getByLabel("Name", { exact: true }).first()).toBeDisabled();
    await write.release();
    await expect(page.getByTestId("grid-row")).toHaveCount(4);
    await expect(create).toHaveCount(0);
  });

  for (const method of ["workspaceInfo", "undoState"] as const) {
    test(`committed insert survives a failed ${method} refresh`, async ({ page }) => {
      const create = await draft(page);
      const read = await pauseFixtureCall(page, method, "SLAB_E_IO");
      await create.click();
      await read.started();
      await read.release();
      await expect(page.getByTestId("toast")).toContainText(/created.*refresh/i);
      await expect(page.getByTestId("grid-row")).toHaveCount(4);
      await expect(page.getByTestId("inspector").getByRole("heading", { name: "Draft Studio" })).toBeVisible();
      await expect(create).toHaveCount(0);
    });
  }

  test("Form Studio's inspector cannot hide a background record confirmation", async ({ page }) => {
    const create = await draft(page);
    const write = await pauseFixtureCall(page, "insertRow");
    await create.click();
    await write.started();
    await page.getByRole("tab", { name: "Form" }).click();
    await write.release();
    await expect(page.getByTestId("toast")).toContainText(/Record #\d+ created in Clients/);
  });

  test("a background insert identifies the row after a failed page refresh", async ({ page }) => {
    const create = await draft(page);
    const write = await pauseFixtureCall(page, "insertRow");
    await create.click();
    await write.started();
    await selectTable(page, "Invoices");
    await expect(page.getByTestId("grid-row").first()).toBeVisible();
    await page.evaluate(async () => {
      const { api, SlabError } = await import("/src/api.ts");
      const pageRows = api.pageRows;
      api.pageRows = async () => {
        api.pageRows = pageRows;
        throw new SlabError("SLAB_E_IO", "Refresh failed");
      };
    });
    await write.release();
    await expect(page.locator(".grid-error-bar")).toContainText("Refresh failed");
    await expect(page.getByTestId("toast")).toContainText(/Record #\d+ created in Clients/);
  });

  test("reselecting a table resumes its hidden draft", async ({ page }) => {
    await draft(page);
    await page.evaluate(async () => {
      const { useStore } = await import("/src/store.ts");
      useStore.getState().closeRecord();
    });
    await selectTable(page, "Clients");
    await expect(page.getByTestId("inspector").getByLabel("Name", { exact: true }).first()).toHaveValue("Draft Studio");
  });

  test("rapid draft reopening restores the most recently edited field", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await draft(page);
    const email = page.getByTestId("inspector").getByLabel("Email", { exact: true }).first();
    await email.fill("draft@example.test");
    await page.evaluate(async () => {
      const { useStore } = await import("/src/store.ts");
      useStore.getState().setInspectorOpen(false);
      await new Promise(requestAnimationFrame);
      useStore.getState().setInspectorOpen(true);
    });
    await expect(email).toBeFocused();
  });

  test("undo compares the draft against the latest saved layout", async ({ page }) => {
    await page.getByRole("tab", { name: "Form" }).click();
    const field = page.locator(".studio-item").nth(1);
    await field.click();
    await field.press("ArrowRight");
    const dirty = page.locator(".studio-dirty");
    await expect(dirty).toBeVisible();
    const reload = (renamed: boolean) => page.evaluate(async renamed => {
      const { useStore } = await import("/src/store.ts");
      const schema = structuredClone(useStore.getState().schema!);
      const saved = schema.layouts.find(item => item.table === "Clients")!;
      saved.updated_at++;
      saved.items = saved.items.map(({ kind, ...rect }) => ({ ...rect, kind }));
      if (renamed) saved.name = "Renamed";
      useStore.setState({ schema });
    }, renamed);
    await reload(false);
    await page.keyboard.press("Meta+z");
    await expect(dirty).toHaveCount(0);
    await reload(true);
    await expect(dirty).toBeVisible();
  });

  test("preview reloads a renamed column on the same record", async ({ page }) => {
    await page.evaluate(async () => {
      const { api } = await import("/src/api.ts");
      // Match the independent snapshots the native IPC boundary returns.
      const { getSchema, readBundle } = api;
      api.getSchema = async () => structuredClone(await getSchema());
      api.readBundle = async (...args) => structuredClone(await readBundle(...args));
    });
    await page.getByRole("tab", { name: "Form" }).click();
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const field = page.locator(".preview-item").filter({ hasText: "Email" });
    await expect(field).toContainText("studio@northlight.example");
    await page.evaluate(async () => {
      const { useStore } = await import("/src/store.ts");
      await useStore.getState().renameColumn("Clients", "Email", "Contact address");
    });
    await expect(page.locator(".preview-item").filter({ hasText: "Contact address" }))
      .toContainText("studio@northlight.example");
  });

  test("preview follows workspace undo", async ({ page }) => {
    const cell = page.locator('.grid-cell[data-column="Name"]').first();
    await cell.dblclick();
    await cell.locator("input").fill("Studio West");
    await page.keyboard.press("Enter");
    await expect(cell).toHaveText("Studio West");
    await cell.click();
    await expect(page.getByTestId("inspector")).toBeVisible();
    await page.getByRole("tab", { name: "Form" }).click();
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(page.locator(".preview-title")).toContainText("Studio West");
    await page.keyboard.press("Meta+z");
    await expect(page.locator(".preview-title")).toContainText("Northlight Studio");
  });

  test("Tab commits an exact link even before lookup finishes", async ({ page }) => {
    await selectTable(page, "Invoices");
    await page.locator('.grid-cell[data-column="Number"]').first().click();
    const client = page.getByRole("combobox", { name: "Client", exact: true });
    await expect(client).toHaveValue(/Northlight/);
    const read = await pauseFixtureCall(page, "readRecord");
    await client.fill("#2");
    await read.started();
    await client.press("Tab");
    await read.release();
    await expect(client).toHaveValue(/Hiraya/);
    await expect(page.locator('.grid-cell[data-column="Client"]').first()).toHaveText("2");
    await client.fill("#3");
    await client.press("Tab");
    await expect(client).toHaveValue(/Fieldnote/);
  });

  test("retrying the same empty relation search clears the previous failure", async ({ page }) => {
    await selectTable(page, "Invoices");
    await page.locator('.grid-cell[data-column="Number"]').first().click();
    const client = page.getByRole("combobox", { name: "Client", exact: true });
    await expect(client).toHaveValue(/Northlight/);
    await client.fill("missing-company");
    const read = await pauseFixtureCall(page, "pageRows", "SLAB_E_IO");
    await read.started();
    await read.release();
    await expect(page.getByText(/Couldn’t load records/)).toBeVisible();
    await client.press("Tab");
    await client.focus();
    await expect(page.getByText(/No matching records/)).toBeVisible();
  });
});

test.describe("workbench geometry and focus", () => {
  test.beforeEach(async ({ page }) => {
    test.skip(page.viewportSize()?.width !== 1440, "run once at laptop size");
    await boot(page);
  });

  test("graph drag follows the pointer, Fit includes distant nodes", async ({ page }) => {
    await page.getByRole("tab", { name: "Schema" }).click();
    const node = page.locator(".schema-node").nth(1);
    const box = (await node.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 100, box.y + 20, { steps: 5 });
    expect.soft((await node.boundingBox())!.x - box.x).toBeCloseTo(80, 0);
    await expect.soft(node).toHaveCSS("cursor", "grabbing");
    await page.mouse.up();
    await expect(node).toHaveCSS("cursor", "grab");
    await page.evaluate(async () => {
      const { useStore } = await import("/src/store.ts");
      const id = useStore.getState().schema!.tables[1].id;
      useStore.setState({ graphPositions: { [id]: { x: 4000, y: 32 } } });
    });
    await page.getByRole("button", { name: "Fit graph" }).click();
    expect(await page.locator(".schema-map-wrap").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  });

  test("keyboard and pointer highlights survive each other", async ({ page }) => {
    await page.getByRole("tab", { name: "Schema" }).click();
    const node = page.locator(".schema-node").first();
    const row = page.locator(".manage-relation-row").first();
    for (const [target, focus] of [[node, node], [row, row.locator("button").first()]]) {
      await focus.focus();
      await target.hover();
      await page.mouse.move(1, 1);
      await expect(target).toHaveClass(/linked/);
      await target.hover();
      await focus.blur();
      await expect(target).toHaveClass(/linked/);
      await page.mouse.move(1, 1);
      await expect(target).not.toHaveClass(/linked/);
    }
  });

  test("one table cannot define a relation", async ({ page }) => {
    await page.evaluate(async () => {
      const { useStore } = await import("/src/store.ts");
      const schema = useStore.getState().schema!;
      useStore.setState({ schema: { ...schema, tables: schema.tables.slice(0, 1), relations: [] } });
    });
    await page.getByRole("tab", { name: "Schema" }).click();
    await expect.soft(page.getByRole("button", { name: "Add Relation" })).toBeDisabled();
    await page.getByRole("button", { name: "+ Table", exact: true }).click();
    const relation = page.getByRole("tab", { name: "New Relation" });
    await expect(relation).toBeDisabled();
    await expect(relation).toHaveAttribute("title", /two tables/i);
  });

  test("wide flexible columns resize by the requested keyboard and pointer distances", async ({ page }) => {
    await page.setViewportSize({ width: 3440, height: 1440 });
    await page.evaluate(async () => {
      const { useStore } = await import("/src/store.ts");
      const schema = structuredClone(useStore.getState().schema!);
      const table = schema.tables.find(t => t.name === "Clients")!;
      table.columns = table.columns.slice(0, 2);
      useStore.setState({ schema });
    });
    const header = page.locator('.grid-head-cell[data-column="Name"]');
    const width = () => header.evaluate(el => el.offsetWidth);
    const before = await width();
    expect(before).toBeGreaterThan(960);
    await header.press("Alt+ArrowRight");
    expect.soft(await width()).toBe(before + 16);
    await header.press("Alt+0");
    const grip = (await header.locator(".column-grip").boundingBox())!;
    const x = grip.x + grip.width / 2;
    const y = grip.y + grip.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 15, y);
    expect.soft(await width()).toBeCloseTo(before + 15, 0);
    await page.mouse.move(x - 20, y);
    await page.mouse.up();
    expect(await width()).toBeCloseTo(before - 20, 0);

    await page.setViewportSize({ width: 1440, height: 900 });
    await header.press("Alt+0");
    expect(await width()).toBeLessThan(960);
    const handle = (await header.locator(".column-grip").boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(1400, handle.y);
    await page.mouse.up();
    expect(await width()).toBe(960);
    await header.press("Alt+ArrowRight");
    expect(await width()).toBe(960);
  });

  test("Option and the physical zero key reset column width", async ({ page }) => {
    const header = page.locator('.grid-head-cell[data-column="Name"]');
    const width = await header.evaluate(el => el.offsetWidth);
    await header.press("Alt+ArrowRight");
    expect(await header.evaluate(el => el.offsetWidth)).toBe(width + 16);
    await header.dispatchEvent("keydown", { key: "º", code: "Digit0", altKey: true });
    expect(await header.evaluate(el => el.offsetWidth)).toBe(width);
  });

  for (const zoom of [1, 2]) {
    test(`arrows clear the sticky ID at zoom ${zoom}`, async ({ page }) => {
      if (zoom !== 1) {
        await page.evaluate(value => localStorage.setItem("slabbase.zoom.v1", String(value)), zoom);
        await page.reload();
      }
      await selectTable(page, "Invoices");
      const grid = page.getByTestId("grid-scroll");
      await grid.focus();
      const offsets: number[] = [];
      for (const direction of ["ArrowRight", "ArrowLeft"]) {
        for (let i = 0; i < 9; i++) {
          await page.keyboard.press(direction);
          offsets.push(await grid.evaluate(el => {
            const cell = el.querySelector(".grid-cell.focused")!.getBoundingClientRect();
            const id = el.querySelector(".id-header")!.getBoundingClientRect();
            const bounds = el.getBoundingClientRect();
            return Math.max(Math.abs(id.left - bounds.left), id.right - cell.left, cell.right - bounds.right);
          }));
        }
      }
      expect(Math.max(...offsets)).toBeLessThanOrEqual(1);
    });
  }

  test("integrity rerun returns focus and Escape closes appearance first", async ({ page }) => {
    const button = page.locator(".integrity-button");
    await button.click();
    const details = page.locator(".integrity-popover");
    await expect(details).toBeVisible();
    await page.getByTestId("appearance-button").press("Enter");
    await expect(page.getByTestId("appearance-popover")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("appearance-popover")).toHaveCount(0);
    await expect(details).toBeVisible();
    const call = await pauseFixtureCall(page, "integrityCheck");
    await details.getByText("Run Again").click();
    await call.started();
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
    await call.release();
    await expect(button).toContainText("Integrity OK");
  });

  test("pending resize extends the canvas through the dimension guide", async ({ page }) => {
    await page.getByRole("tab", { name: "Form" }).click();
    const item = page.locator(".studio-item").last();
    await item.click();
    const box = (await item.locator(".resize-handle.s").boundingBox())!;
    await page.mouse.move(box.x + 3, box.y + 3);
    await page.mouse.down();
    await page.mouse.move(box.x + 3, box.y + 220, { steps: 5 });
    const bottom = await page.locator(".resize-guide-box span").evaluate(el =>
      el.getBoundingClientRect().bottom - el.closest(".canvas")!.getBoundingClientRect().bottom);
    await page.mouse.up();
    expect(bottom).toBeLessThanOrEqual(0);
  });

  test("preview respects a shorter portal and shows all stored columns", async ({ page }) => {
    const expected = await page.evaluate(async () => {
      const { useStore } = await import("/src/store.ts");
      const schema = structuredClone(useStore.getState().schema!);
      const portal = schema.layouts[0].items.find(i => i.kind.kind === "portal")!;
      Object.assign(portal.kind, { rows: 1, columns: [] });
      const relation = schema.relations.find(r => r.name === portal.kind.relation)!;
      const child = schema.tables.find(t => t.name === relation.child_table)!;
      const columns = child.columns.filter(c => !["lookup", "formula"].includes(c.ty.kind));
      child.columns.push(
        { ...columns[0], id: "extra", name: "Reference", ty: { kind: "text" } },
        { ...columns[0], id: "calc", name: "Computed", ty: { kind: "formula", expression: "1" } },
      );
      useStore.setState({ schema });
      return [...columns.map(c => c.name), "Reference"];
    });
    await page.getByRole("tab", { name: "Form" }).click();
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(page.locator(".preview-item tbody tr")).toHaveCount(1);
    await expect(page.locator(".preview-item th")).toHaveText(expected);
  });

  test("computed portal headers align with their displayed values", async ({ page }) => {
    await selectTable(page, "Invoices");
    await page.locator('.grid-cell[data-column="Number"]').first().click();
    const computed = page.locator(".portal-grid-head .computed").last();
    await expect(computed).toHaveClass(/numeric/);
    await page.evaluate(async () => {
      const { useStore } = await import("/src/store.ts");
      const schema = structuredClone(useStore.getState().schema!);
      const line = schema.tables.find(t => t.name === "Line Items")!;
      line.columns.find(c => c.name === "Description")!.ty = { kind: "formula", expression: '"Text"' };
      useStore.setState({ schema });
    });
    const title = page.locator(".portal-grid-head .computed").filter({ hasText: "Description" });
    await expect(title).toBeVisible();
    await expect(title).not.toHaveClass(/numeric/);
  });
});

test.describe("dialog lifetime", () => {
  test.beforeEach(async ({ page }) => {
    test.skip(page.viewportSize()?.width !== 1440, "run once at laptop size");
    await boot(page);
  });

  test("late import completion leaves a reopened import intact", async ({ page }) => {
    await mockImport(page);
    const apply = await validatedImport(page);
    const write = await pauseFixtureCall(page, "applyImport");
    await apply.click();
    await write.started();
    await page.keyboard.press("Escape");
    await page.getByTestId("import-dialog").waitFor({ state: "detached" });
    const next = await validatedImport(page);
    await write.release();
    await expect(page.getByTestId("toast")).toContainText("Imported 1 row");
    await settle(page);
    await expect(next).toBeEnabled();
  });

  test("refresh failure after import reports that the write committed", async ({ page }) => {
    await mockImport(page);
    const apply = await validatedImport(page);
    const read = await pauseFixtureCall(page, "getSchema", "SLAB_E_IO");
    await apply.click();
    await read.started();
    await expect(page.getByTestId("import-dialog")).toHaveCount(0);
    await read.release();
    await expect(page.getByTestId("toast")).toContainText(/imported.*refresh/i);
  });

  test("an old PDF cannot put a warning on a different report", async ({ page }) => {
    await mockPdfExport(page);
    await page.getByRole("button", { name: "Print or Export PDF" }).click();
    const write = await pauseFixtureCall(page, "exportTablePdf");
    await page.getByRole("button", { name: "Export PDF", exact: true }).click();
    await write.started();
    await page.getByLabel("Title", { exact: true }).fill("New report");
    await expect(page.getByRole("button", { name: "Exporting…" })).toBeDisabled();
    await write.release();
    await expect(page.getByRole("button", { name: "Export PDF", exact: true })).toBeEnabled();
    await expect(page.getByText(/PDF stopped/)).toHaveCount(0);
    await expect(page.getByText(/PDF written/)).toHaveCount(0);
  });

  test("closing print cannot hide a failed PDF write", async ({ page }) => {
    await mockPdfExport(page);
    await page.getByRole("button", { name: "Print or Export PDF" }).click();
    const write = await pauseFixtureCall(page, "exportTablePdf", "SLAB_E_IO");
    await page.getByRole("button", { name: "Export PDF", exact: true }).click();
    await write.started();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("print-dialog")).toHaveCount(0);
    await write.release();
    await expect(page.getByTestId("toast")).toContainText("SLAB_E_IO");
  });

  test("a checkbox keeps its keyboard focus ring through dismissal", async ({ page, browserName }) => {
    await page.getByRole("button", { name: "Import", exact: true }).click();
    const sheet = page.getByTestId("import-dialog");
    const box = sheet.getByRole("checkbox").first();
    await sheet.locator("select").first().focus();
    await page.keyboard.press(browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab");
    await expect(box).toBeFocused();
    const rings = await box.evaluate(async el => {
      const before = getComputedStyle(el).outlineWidth;
      const panel = el.closest('[role="dialog"]')!;
      const closing = new Promise<void>(resolve => {
        const observer = new MutationObserver(() => {
          if (!panel.classList.contains("is-closing")) return;
          observer.disconnect();
          resolve();
        });
        observer.observe(panel, { attributes: true });
      });
      panel.querySelector<HTMLButtonElement>(".modal-header button")!.click();
      await closing;
      return [before, getComputedStyle(el).outlineWidth];
    });
    expect(rings).toEqual(["2px", "2px"]);
  });

  test("linked labels prefer stored number columns over incidental text", async ({ page }) => {
    const title = await page.evaluate(async () => {
      const { titleColumn } = await import("/src/types.ts");
      const { useStore } = await import("/src/store.ts");
      const table = structuredClone(useStore.getState().schema!.tables[0]);
      table.columns[0].name = "Memo";
      Object.assign(table.columns[1], { name: "Number", ty: { kind: "integer" } });
      return titleColumn(table)?.name;
    });
    expect(title).toBe("Number");
  });
});
