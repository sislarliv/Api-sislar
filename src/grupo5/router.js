// Router do Grupo 5. Recebe a autenticação por injeção, para rodar na API e em testes isolados.
import { Router } from "express";
import { calendarioRouter, eventosRouter } from "./eventos.js";
import { dashboardRouter } from "./dashboard.js";
import { exportacoesRouter } from "./exportacoes.js";
import { iaRouter } from "./ia.js";
import { relatoriosRouter } from "./relatorios.js";

export function createGrupo5Router({ requireAuth, requirePerm }) {
  const deps = { requirePerm };
  const router = Router();
  router.use("/eventos", requireAuth, eventosRouter(deps));
  router.use("/calendario", requireAuth, calendarioRouter(deps));
  router.use("/dashboard", requireAuth, dashboardRouter(deps));
  router.use("/relatorios", requireAuth, relatoriosRouter(deps));
  router.use("/exportacoes", requireAuth, exportacoesRouter(deps));
  router.use("/ia", requireAuth, iaRouter(deps));
  return router;
}
