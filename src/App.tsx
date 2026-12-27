import { lazy, Suspense, useEffect } from "react";
import { quandoOcioso, registrarTti } from "@/lib/apm";
import { createHashRouter, RouterProvider } from "react-router-dom";
import { AppShell } from "@/components/layout/AppShell";
import { ErroAplicacao } from "@/components/layout/ErroAplicacao";
import { VisaoGeral } from "@/routes/VisaoGeral/VisaoGeral";
import { Bloqueio } from "@/routes/Bloqueio/Bloqueio";
import { ErroBloqueio } from "@/routes/Bloqueio/ErroBloqueio";
import { useAtalhosZoom } from "@/hooks/useZoom";
import { VisorZoom } from "@/components/layout/VisorZoom";

// Rota inicial (VisaoGeral) e a tela de bloqueio (segurança, pode ser o
// primeiro paint) ficam em import direto — code-splitting é só pras
// rotas que o usuário navega DEPOIS do primeiro paint, não pro que já
// abre com o app.
const Extrato = lazy(() => import("@/routes/Extrato/Extrato").then((m) => ({ default: m.Extrato })));
const Orcamentos = lazy(() => import("@/routes/Orcamentos/Orcamentos").then((m) => ({ default: m.Orcamentos })));
const Carteira = lazy(() => import("@/routes/Carteira/Carteira").then((m) => ({ default: m.Carteira })));
const Calculadoras = lazy(() =>
  import("@/routes/Calculadoras/Calculadoras").then((m) => ({ default: m.Calculadoras })),
);
const Configuracoes = lazy(() =>
  import("@/routes/Configuracoes/Configuracoes").then((m) => ({ default: m.Configuracoes })),
);

const ROTAS_PRECARGA = [
  () => import("@/routes/Extrato/Extrato"),
  () => import("@/routes/Orcamentos/Orcamentos"),
  () => import("@/routes/Carteira/Carteira"),
  () => import("@/routes/Calculadoras/Calculadoras"),
  () => import("@/routes/Configuracoes/Configuracoes"),
];

function precarregarRotasOciosas() {
  let indice = 0;
  function proxima() {
    if (indice >= ROTAS_PRECARGA.length) return;
    quandoOcioso(() => {
      ROTAS_PRECARGA[indice]()
        .catch(() => {})
        .finally(() => {
          indice++;
          proxima();
        });
    });
  }
  proxima();
}

/** Fundo preto sólido igual ao resto do app — evita flash de layout
 * (branco/vazio) enquanto o chunk da rota carrega. */
function RotaFallback() {
  return <div className="h-full bg-black" />;
}

function comSuspense(elemento: React.ReactNode) {
  return <Suspense fallback={<RotaFallback />}>{elemento}</Suspense>;
}

const router = createHashRouter([
  {
    path: "/",
    element: <AppShell />,
    errorElement: <ErroAplicacao />,
    children: [
      { index: true, element: <VisaoGeral /> },
      { path: "extrato", element: comSuspense(<Extrato />) },
      { path: "orcamentos", element: comSuspense(<Orcamentos />) },
      { path: "carteira", element: comSuspense(<Carteira />) },
      { path: "calculadoras", element: comSuspense(<Calculadoras />) },
      { path: "configuracoes", element: comSuspense(<Configuracoes />) },
    ],
  },
  { path: "/bloqueio", element: <Bloqueio />, errorElement: <ErroBloqueio /> },
]);

function App() {
  useAtalhosZoom();
  // Primeiro commit do app pintado → espera o main thread ficar ocioso e
  // registra o Time to Interactive (perf.log: "cold start main→TTI").
  useEffect(() => {
    registrarTti();
    precarregarRotasOciosas();
  }, []);
  return (
    <>
      <RouterProvider router={router} />
      <VisorZoom />
    </>
  );
}

export default App;
