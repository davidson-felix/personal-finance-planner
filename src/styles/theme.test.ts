import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";

// `?raw` de .css chega vazio no Vitest (CSS fora de `test.css.include` é
// esvaziado), então o arquivo é lido do disco. O especificador tipado como
// `string` evita exigir `@types/node` só para este teste.
const { readFileSync } = (await import("node:fs" as string)) as { readFileSync(caminho: URL, codificacao: "utf8"): string };
const TEMA = readFileSync(new URL("./theme.css", import.meta.url), "utf8");
const TAILWIND = readFileSync(new URL("../../node_modules/tailwindcss/index.css", import.meta.url), "utf8");
const SERIES_DA_PALETA = [1, 2, 3, 4, 5];
const NIVEIS_DE_DESVIO = ["muito-abaixo", "abaixo", "na-media", "acima", "muito-acima"];

function extrairHex(css: string, token: string): string {
  const match = css.match(new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})`));
  if (!match) throw new Error(`Token ${token} não encontrado`);
  return match[1];
}

function canalLinear(c: number): number {
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminanciaRelativa(hex: string): number {
  const r = canalLinear(parseInt(hex.slice(1, 3), 16) / 255);
  const g = canalLinear(parseInt(hex.slice(3, 5), 16) / 255);
  const b = canalLinear(parseInt(hex.slice(5, 7), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function razaoContrasteWcag(hex1: string, hex2: string): number {
  const l1 = luminanciaRelativa(hex1);
  const l2 = luminanciaRelativa(hex2);
  const maior = Math.max(l1, l2);
  const menor = Math.min(l1, l2);
  return (maior + 0.05) / (menor + 0.05);
}

/** Compila `theme.css` como o build faz; só o `@import "tailwindcss"` é real, o resto (fontes, animações) vem vazio. */
async function compilarTema(): Promise<{ build(candidatos: string[]): string }> {
  return compile(TEMA, {
    base: "src/styles",
    loadStylesheet: async (id: string, base: string) => ({ path: id, base, content: id === "tailwindcss" ? TAILWIND : "" }),
  });
}

describe("theme.css", () => {
  // Regressão v2.9.0: o Tailwind v4 poda do CSS final a variável de `@theme`
  // que nenhuma classe usa. A cor das séries só é lida por `var(--color-serie-N)`
  // montado em tempo de execução (GraficoSimulacao), invisível ao scanner:
  // a série 2 e a 3 sumiam do gráfico e da legenda.
  it("emite a cor de toda série do gráfico mesmo sem nenhuma classe que a use", async () => {
    const css = (await compilarTema()).build([]);
    for (const n of SERIES_DA_PALETA) {
      expect(css, `--color-serie-${n}`).toMatch(new RegExp(`--color-serie-${n}:\\s*#[0-9a-f]{6}`));
    }
  });

  it("emite as cinco cores de desvio da média lidas só por var() no gráfico de gastos", async () => {
    const css = (await compilarTema()).build([]);
    for (const nivel of NIVEIS_DE_DESVIO) {
      expect(css, `--color-desvio-${nivel}`).toMatch(new RegExp(`--color-desvio-${nivel}:\\s*#[0-9a-f]{6}`));
    }
  });

  // Redesenho da Visão Geral Cores de série validadas para contraste sobre #0b0b0e.
  it("emite as três cores do semáforo de gastos lidas só por var() nos minigráficos", async () => {
    const css = (await compilarTema()).build([]);
    expect(css).toMatch(/--color-semaforo-verde:\s*#1fa874/);
    expect(css).toMatch(/--color-semaforo-amarelo:\s*#d19a00/);
    expect(css).toMatch(/--color-semaforo-vermelho:\s*#e0533f/);
  });

  it("U8 · define --color-classe-internacional como #7c3aed para contraste mínimo 3:1", async () => {
    const css = (await compilarTema()).build([]);
    expect(css).toMatch(/--color-classe-internacional:\s*#7c3aed/);
  });

  it("U8 · define container-tabela de 56rem no @theme", async () => {
    const css = (await compilarTema()).build(["@max-tabela:hidden"]);
    expect(css).toMatch(/--container-tabela:\s*56rem/);
  });

  // K1: IBM Plex Sans em todo o programa, números inclusive.
  describe("fonte única IBM Plex Sans", () => {
    const FONTES = readFileSync(new URL("./fonts-latin.css", import.meta.url), "utf8");
    const PACOTE = readFileSync(new URL("../../package.json", import.meta.url), "utf8");

    it("font-sans e font-mono apontam para IBM Plex Sans", async () => {
      const css = (await compilarTema()).build(["font-sans", "font-mono"]);
      expect(css).toMatch(/--font-sans:\s*"IBM Plex Sans Variable"/);
      expect(css).toMatch(/--font-mono:\s*"IBM Plex Sans Variable"/);
    });

    it("font-mono mantém os algarismos alinhados com tabular-nums", async () => {
      const css = (await compilarTema()).build(["font-mono"]);
      const regra = /\.font-mono\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
      expect(regra).toMatch(/font-feature-settings:\s*var\(--font-mono--font-feature-settings/);
      expect(css).toMatch(/--font-mono--font-feature-settings:\s*"tnum"/);
    });

    it("só IBM Plex Sans é declarada e empacotada", () => {
      const familias = new Set([...FONTES.matchAll(/font-family:\s*"([^"]+)"/g)].map((m) => m[1]));
      expect([...familias]).toEqual(["IBM Plex Sans Variable"]);
      expect(PACOTE).toMatch(/"@fontsource-variable\/ibm-plex-sans"/);
      expect(PACOTE).not.toMatch(/@fontsource-variable\/(inter|roboto-mono)/);
      expect(TEMA).not.toMatch(/Inter Variable|Roboto Mono/);
    });
  });

  it("contraste do texto sutil · --color-fg-subtle passa de 4,5:1 sobre todas as superfícies", () => {
    const fgSubtle = extrairHex(TEMA, "--color-fg-subtle");
    const superficies = [
      "--color-bg",
      "--color-bg-elevated",
      "--color-surface",
      "--color-surface-hover",
    ];
    for (const surfaceToken of superficies) {
      const surfaceHex = extrairHex(TEMA, surfaceToken);
      const razao = razaoContrasteWcag(fgSubtle, surfaceHex);
      expect(razao, `${fgSubtle} sobre ${surfaceToken} (${surfaceHex})`).toBeGreaterThanOrEqual(4.5);
    }
  });

  // Redesenho de Orçamentos, item 0b): tema verde só na área da aba.
  describe("tema verde da aba Orçamentos", () => {
    const bloco = /\[data-tema="orcamentos"\]\s*\{([^}]*)\}/.exec(TEMA)?.[1] ?? "";
    const valor = (nome: string) => new RegExp(`${nome}:\\s*(#[0-9a-f]{6})`).exec(bloco)?.[1];
    const valorEfetivo = (nome: string) => valor(nome) ?? extrairHex(TEMA, nome);

    function luminancia(hex: string): number {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    function contraste(a: string, b: string): number {
      const [claro, escuro] = [luminancia(a), luminancia(b)].sort((x, y) => y - x);
      return (claro + 0.05) / (escuro + 0.05);
    }

    it("usa o fundo, as superfícies e o texto do resto do programa e mantém o acento e os estados", () => {
      for (const nome of ["--color-bg", "--color-surface", "--color-surface-hover", "--color-border", "--color-fg", "--color-fg-muted"]) {
        expect(bloco, nome).not.toMatch(new RegExp(`${nome}:`));
      }
      for (const nome of ["background", "foreground", "card", "card-foreground", "popover", "popover-foreground", "primary", "primary-foreground", "secondary", "secondary-foreground", "muted", "muted-foreground", "accent", "accent-foreground", "border"]) {
        expect(bloco, nome).not.toMatch(new RegExp(`(^|[\\s;])--${nome}:`, "m"));
      }
      expect({
        cta: valor("--color-cta"),
        positive: valor("--color-positive"),
        warning: valor("--color-warning"),
        negative: valor("--color-negative"),
      }).toEqual({ cta: "#72d8a4", positive: "#3fbf86", warning: "#f2b33d", negative: "#f07a6e" });
      expect(bloco).toMatch(/--font-sans:\s*"IBM Plex Sans Variable"/);
      expect(bloco).toMatch(/font-family:\s*var\(--font-sans\)/);
    });

    it("todo texto e estado passa de 4,5:1 sobre o fundo, a superfície e a linha em foco", () => {
      for (const texto of ["--color-fg", "--color-fg-muted", "--color-cta", "--color-positive", "--color-warning", "--color-negative"]) {
        for (const fundo of ["--color-bg", "--color-surface", "--color-surface-hover"]) {
          const razao = contraste(valorEfetivo(texto), valorEfetivo(fundo));
          expect(razao, `${texto} sobre ${fundo}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    // R6 (escolha (d) de 29/10): o <Toaster> mora fora de [data-tema], então o toast da aba recebe o tema pela classe.
    it("o toast do Desfazer da aba ganha os tokens verdes e o botão no acento da aba", () => {
      expect(TEMA).toMatch(/\.toast-orcamento,\s*\[data-tema="orcamentos"\]\s*\{/);
      const regra = (seletor: RegExp) => new RegExp(`${seletor.source}\\s*\\{([^}]*)\\}`).exec(TEMA)?.[1] ?? "";
      const toast = regra(/\[data-sonner-toast\]\.toast-orcamento/);
      expect(toast).toMatch(/--normal-bg:\s*var\(--color-surface\)/);
      expect(toast).toMatch(/--normal-text:\s*var\(--color-fg\)/);
      expect(toast).toMatch(/--normal-border:\s*var\(--color-border\)/);
      const botao = regra(/\[data-sonner-toast\]\[data-styled="true"\]\.toast-orcamento \[data-button\]/);
      expect(botao).toMatch(/background:\s*var\(--color-cta\)/);
      expect(botao).toMatch(/color:\s*var\(--color-cta-foreground\)/);
    });

    it("sai no CSS compilado mesmo sem nenhuma classe que o use", async () => {
      const css = (await compilarTema()).build([]);
      expect(css).toMatch(/\[data-tema="orcamentos"\]\s*\{[^}]*--color-cta:\s*#72d8a4/);
    });
  });

  // G1: borda de campo a 3,80:1 e foco no acento, para o app inteiro.
  it("emite o token de borda de campo a 40% de branco e o de foco no acento quando uma classe os usa", async () => {
    const css = (await compilarTema()).build(["border-field-border", "outline-focus", "ring-focus"]);
    expect(css).toMatch(/--color-field-border:\s*rgba\(255,\s*255,\s*255,\s*0?\.4\)/);
    expect(css).toMatch(/--color-focus:\s*var\(--color-cta\)/);
  });

  it("emite tokens Grade de Filetes OLED, utilitários max-w-container-* e T2 viewport/scroll", async () => {
    const css = (await compilarTema()).build([
      "bg-bg-window",
      "bg-bg-elev",
      "border-hairline",
      "border-hairline-strong",
      "text-pos-sobria",
      "text-coral-sobria",
      "bg-esmeralda-bg",
      "text-esmeralda-fg",
      "text-bill-name",
      "text-bill-amount",
      "max-w-container-foco",
      "max-w-container-analise",
      "max-w-container-busca",
    ]);
    expect(css).toMatch(/--color-bg-window:\s*#040506/);
    expect(css).toMatch(/--color-bg-elev:\s*#0a0c0e/);
    expect(css).toMatch(/--color-hairline:/);
    expect(css).toMatch(/--color-hairline-strong:/);
    expect(css).toMatch(/--color-pos-sobria:\s*#6bb89c/);
    expect(css).toMatch(/--color-coral-sobria:\s*#d98282/);
    expect(css).toMatch(/--color-esmeralda-fg:\s*#6ee7b7/);
    expect(css).toMatch(/--text-bill-name:\s*1\.75rem/);
    expect(css).toMatch(/--text-bill-amount:\s*2\.875rem/);
    expect(css).toMatch(/\.max-w-container-foco\s*\{[^}]*max-width:\s*var\(--container-foco\)/);
    expect(css).toMatch(/\.max-w-container-analise\s*\{[^}]*max-width:\s*var\(--container-analise\)/);
    expect(css).toMatch(/\.max-w-container-busca\s*\{[^}]*max-width:\s*var\(--container-busca\)/);
    expect(css).toMatch(/\.t2-viewport\s*\{[^}]*mask-image:/);
    expect(css).toMatch(/@keyframes t2-scroll/);
  });
});
