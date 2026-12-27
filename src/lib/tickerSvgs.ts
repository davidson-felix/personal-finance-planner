import { createElement, memo, useId, type ReactElement } from "react";
import { cn } from "cn";
import { resolucaoMarcadorTicker, type MarcadorResolvido } from "./tickerBandeiras";

const BANDEIRAS_RAW = import.meta.glob<string>("/public/bandeiras/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
});

const MARCADORES_RAW = import.meta.glob<string>("/public/marcadores/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
});

function indexarPorCodigo(glob: Record<string, string>): Record<string, string> {
  const mapa: Record<string, string> = {};
  for (const [caminho, svg] of Object.entries(glob)) {
    const codigo = caminho.slice(caminho.lastIndexOf("/") + 1, -".svg".length);
    mapa[codigo] = svg;
  }
  return mapa;
}

const SVGS_BANDEIRAS = indexarPorCodigo(BANDEIRAS_RAW);
const SVGS_MARCADORES = indexarPorCodigo(MARCADORES_RAW);

interface NoSvg {
  tag: string;
  attrs: Record<string, string>;
  children: NoSvg[];
}

const CACHE_ARVORE_SVG = new Map<string, NoSvg | null>();

const MAPA_ATRIBUTOS_REACT: Record<string, string> = {
  "clip-path": "clipPath",
  "clip-rule": "clipRule",
  "fill-opacity": "fillOpacity",
  "fill-rule": "fillRule",
  "stop-color": "stopColor",
  "stop-opacity": "stopOpacity",
  "stroke-dasharray": "strokeDasharray",
  "stroke-dashoffset": "strokeDashoffset",
  "stroke-linecap": "strokeLinecap",
  "stroke-linejoin": "strokeLinejoin",
  "stroke-miterlimit": "strokeMiterlimit",
  "stroke-opacity": "strokeOpacity",
  "stroke-width": "strokeWidth",
  "xlink:href": "href",
};

const ATRIBUTOS_IGNORADOS = new Set(["xmlns", "xmlns:xlink", "xml:space"]);

function extrairNoElement(el: Element): NoSvg {
  const attrs: Record<string, string> = {};
  for (let i = 0; i < el.attributes.length; i += 1) {
    const attr = el.attributes[i];
    if (ATRIBUTOS_IGNORADOS.has(attr.name)) continue;
    attrs[attr.name] = attr.value;
  }
  const children: NoSvg[] = [];
  for (let i = 0; i < el.children.length; i += 1) {
    children.push(extrairNoElement(el.children[i]));
  }
  return { tag: el.tagName.toLowerCase(), attrs, children };
}

function parsearSvg(chave: string, raw: string): NoSvg | null {
  if (CACHE_ARVORE_SVG.has(chave)) {
    return CACHE_ARVORE_SVG.get(chave) ?? null;
  }
  if (typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(raw, "image/svg+xml");
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== "svg") {
    CACHE_ARVORE_SVG.set(chave, null);
    return null;
  }
  const arvore = extrairNoElement(root);
  CACHE_ARVORE_SVG.set(chave, arvore);
  return arvore;
}

function prefixarValor(nome: string, valor: string, prefixo: string): string {
  if (nome === "id") return `${prefixo}${valor}`;
  if ((nome === "href" || nome === "xlink:href") && valor.startsWith("#")) {
    return `#${prefixo}${valor.slice(1)}`;
  }
  if (valor.includes("url(#")) {
    return valor.replace(/url\(#([^)]+)\)/g, (_m, id: string) => `url(#${prefixo}${id})`);
  }
  return valor;
}

function montarElemento(no: NoSvg, prefixo: string, chave: number | string, raiz: boolean): ReactElement {
  const props: Record<string, unknown> = { key: chave };
  for (const [nome, valor] of Object.entries(no.attrs)) {
    if (raiz && (nome === "width" || nome === "height")) continue;
    const propNome = MAPA_ATRIBUTOS_REACT[nome] ?? nome;
    props[propNome] = prefixarValor(nome, valor, prefixo);
  }
  if (raiz) {
    props["aria-hidden"] = "true";
    props.shapeRendering = "geometricPrecision";
    props.className = "block size-full";
  }
  const filhos = no.children.map((filho, idx) => montarElemento(filho, prefixo, idx, false));
  return createElement(no.tag, props, ...filhos);
}

function obterSvgBruto(resolvido: MarcadorResolvido): string | null {
  return resolvido.tipo === "marcador"
    ? (SVGS_MARCADORES[resolvido.codigo] ?? null)
    : (SVGS_BANDEIRAS[resolvido.codigo] ?? null);
}

export interface MarcadorTickerSvgProps {
  rotulo: string;
  marcador?: string | null;
  className?: string;
}

/** Renderiza o SVG oficial de `public/bandeiras/*.svg` ou `public/marcadores/*.svg`
 * inline em alta nitidez (`shape-rendering="geometricPrecision"`), sem `dangerouslySetInnerHTML`
 * e com IDs isolados por clone via `useId()`. */
export const MarcadorTickerSvg = memo(function MarcadorTickerSvg({
  rotulo,
  marcador,
  className,
}: MarcadorTickerSvgProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const resolvido = resolucaoMarcadorTicker({ rotulo, marcador });
  if (!resolvido) return null;

  const raw = obterSvgBruto(resolvido);
  if (!raw) return null;

  const chaveCache = `${resolvido.tipo}:${resolvido.codigo}`;
  const arvore = parsearSvg(chaveCache, raw);
  if (!arvore) return null;

  const prefixo = `${resolvido.codigo}_${uid}_`;
  const svg = montarElemento(arvore, prefixo, "svg", true);

  return createElement(
    "span",
    {
      "aria-hidden": "true",
      "data-marcador": resolvido.codigo,
      className: cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden bg-bg-elev outline-1 -outline-offset-1 outline-white/15",
        resolvido.tipo === "marcador" ? "size-4 rounded-full" : "h-3.25 w-4.5 rounded-xs",
        className,
      ),
    },
    svg,
  );
});
