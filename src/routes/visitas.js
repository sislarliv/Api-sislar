import { Router } from "express";
import { z } from "zod";
import { audit, notFound } from "../db/helpers.js";
import { present, prisma } from "../db/prisma.js";
import { HttpError } from "../lib/httpError.js";
import { offset, pageMeta, pageSchema } from "../lib/paging.js";
import { emailSchema } from "../lib/schemas.js";
import { asyncHandler } from "../middleware/async.js";
import { requireAuth, requirePerm } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";

const router = Router();

router.use(requireAuth);

function changePendingVisitStatus(status, action) {
  return asyncHandler(async (req, res) => {
    const updated = await prisma.$transaction(async (tx) => {
      const current = await tx.visits.findUnique({ where: { id: req.params.id } });
      if (!current) notFound("Visita não encontrada.");
      if (!current.scheduled_at) throw new HttpError(409, "A visita não é um agendamento.");
      if (current.status !== "pendente") {
        throw new HttpError(409, "Apenas visitas pendentes podem ser alteradas.");
      }

      const changed = await tx.visits.updateMany({
        where: { id: current.id, status: "pendente", scheduled_at: { not: null } },
        data: { status },
      });
      if (changed.count !== 1) {
        throw new HttpError(409, "O status da visita foi alterado por outro usuário.");
      }

      const visit = await tx.visits.findUnique({ where: { id: current.id } });
      await audit(tx, {
        userId: req.user.id,
        action,
        entity: "visita",
        entityId: current.id,
        payload: { statusAnterior: current.status, statusNovo: status },
      });
      return visit;
    });
    res.json(present(updated));
  });
}

router.get(
  "/visitantes",
  requirePerm("visitantes.manage"),
  validate(pageSchema.extend({ q: z.string().trim().max(80).optional() }), "query"),
  asyncHandler(async (req, res) => {
    const { page, limit, q } = req.query;
    const where = q ? {
      OR: [
        { name: { contains: q, mode: "insensitive" } },
        { phone: { contains: q, mode: "insensitive" } },
      ],
    } : undefined;
    const [total, rows] = await Promise.all([
      prisma.visitors.count({ where }),
      prisma.visitors.findMany({
        where,
        orderBy: { name: "asc" },
        skip: offset(page, limit),
        take: limit,
      }),
    ]);
    res.json({ data: present(rows), meta: pageMeta(page, limit, total) });
  }),
);

router.post(
  "/visitantes",
  requirePerm("visitantes.manage"),
  validate(z.object({
    name: z.string().trim().min(3).max(120),
    phone: z.string().trim().min(7).max(30),
    email: emailSchema.nullish(),
    document: z.string().trim().max(40).nullish(),
  })),
  asyncHandler(async (req, res) => {
    const row = await prisma.$transaction(async (tx) => {
      const visitor = await tx.visitors.create({
        data: {
          name: req.body.name,
          phone: req.body.phone,
          email: req.body.email ?? null,
          document: req.body.document ?? null,
        },
      });
      await audit(tx, {
        userId: req.user.id,
        action: "criar",
        entity: "visitante",
        entityId: visitor.id,
      });
      return visitor;
    });
    res.status(201).json(present(row));
  }),
);

router.post(
  "/agendamentos",
  requirePerm("visitantes.manage"),
  validate(z.object({
    visitType: z.literal("individual"),
    visitorId: z.string().uuid(),
    patientId: z.string().regex(/^[A-Za-z0-9_-]+$/),
    scheduledAt: z.coerce.date(),
    peopleCount: z.number().int().min(1),
    notes: z.string().trim().max(500).nullish(),
  })),
  asyncHandler(async (req, res) => {
    const [visitor, patient] = await Promise.all([
      prisma.visitors.findUnique({ where: { id: req.body.visitorId }, select: { id: true, name: true } }),
      prisma.patients.findUnique({ where: { id: req.body.patientId }, select: { id: true } }),
    ]);
    if (!visitor) notFound("Visitante não encontrado.");
    if (!patient) notFound("Idoso não encontrado.");

    const row = await prisma.$transaction(async (tx) => {
      const visit = await tx.visits.create({
        data: {
          visit_type: req.body.visitType,
          status: "pendente",
          visitor_id: visitor.id,
          patient_id: patient.id,
          visitor_name: visitor.name,
          relation: null,
          scheduled_at: req.body.scheduledAt,
          people_count: req.body.peopleCount,
          arrived_at: null,
          registered_by: req.user.id,
          notes: req.body.notes ?? null,
        },
      });
      await audit(tx, {
        userId: req.user.id,
        action: "agendar",
        entity: "visita",
        entityId: visit.id,
        payload: {
          visitorId: visitor.id,
          patientId: patient.id,
          statusAnterior: null,
          statusNovo: "pendente",
        },
      });
      return visit;
    });
    res.status(201).json(present(row));
  }),
);

router.post(
  "/gerais",
  requirePerm("visitantes.manage"),
  validate(z.object({
    visitorId: z.string().uuid(),
    peopleCount: z.number().int().min(1).optional(),
    notes: z.string().trim().max(500).nullish(),
  })),
  asyncHandler(async (req, res) => {
    const visitor = await prisma.visitors.findUnique({
      where: { id: req.body.visitorId },
      select: { id: true, name: true },
    });
    if (!visitor) notFound("Visitante não encontrado.");

    const row = await prisma.$transaction(async (tx) => {
      const visit = await tx.visits.create({
        data: {
          visit_type: "geral",
          status: "em_andamento",
          visitor_id: visitor.id,
          patient_id: null,
          visitor_name: visitor.name,
          relation: null,
          scheduled_at: null,
          people_count: req.body.peopleCount ?? 1,
          arrived_at: new Date(),
          registered_by: req.user.id,
          notes: req.body.notes ?? null,
        },
      });
      await audit(tx, {
        userId: req.user.id,
        action: "registrar_geral",
        entity: "visita",
        entityId: visit.id,
        payload: { visitorId: visitor.id, statusAnterior: null, statusNovo: "em_andamento" },
      });
      return visit;
    });
    res.status(201).json(present(row));
  }),
);

router.get(
  "/agendamentos",
  requirePerm("visitantes.manage"),
  validate(pageSchema, "query"),
  asyncHandler(async (req, res) => {
    const where = { scheduled_at: { not: null } };
    const [total, rows] = await Promise.all([
      prisma.visits.count({ where }),
      prisma.visits.findMany({
        where,
        include: {
          visitors: { select: { id: true, name: true, phone: true } },
          patients: { select: { id: true, name: true } },
        },
        orderBy: { scheduled_at: "asc" },
        skip: offset(req.query.page, req.query.limit),
        take: req.query.limit,
      }),
    ]);
    const data = rows.map(({ visitors, patients, ...visit }) => ({
      ...present(visit),
      visitor: present(visitors),
      patient: present(patients),
    }));
    res.json({ data, meta: pageMeta(req.query.page, req.query.limit, total) });
  }),
);

router.patch(
  "/agendamentos/:id/aprovar",
  requirePerm("visitantes.manage"),
  changePendingVisitStatus("aprovada", "aprovar"),
);

router.patch(
  "/agendamentos/:id/recusar",
  requirePerm("visitantes.manage"),
  changePendingVisitStatus("recusada", "recusar"),
);

router.patch(
  "/agendamentos/:id/cancelar",
  requirePerm("visitantes.manage"),
  changePendingVisitStatus("cancelada", "cancelar"),
);

router.get("/", requirePerm("modulo.visitas"), asyncHandler(async (_req, res) => {
  const rows = await prisma.visits.findMany({ orderBy: { arrived_at: "desc" } });
  res.json({ data: present(rows) });
}));

router.post(
  "/",
  requirePerm("modulo.visitas"),
  validate(z.object({
    patientId: z.string().regex(/^[A-Za-z0-9_-]+$/),
    visitorName: z.string().trim().min(3).max(120),
    relation: z.string().trim().min(2).max(40),
    document: z.string().trim().max(40).optional(),
    arrivedAt: z.coerce.date().optional(),
    notes: z.string().trim().max(500).optional(),
  })),
  asyncHandler(async (req, res) => {
    const row = await prisma.$transaction(async (tx) => {
      const visit = await tx.visits.create({
        data: {
          visit_type: "individual",
          status: "em_andamento",
          patient_id: req.body.patientId,
          visitor_name: req.body.visitorName,
          relation: req.body.relation,
          document: req.body.document ?? null,
          arrived_at: req.body.arrivedAt ?? new Date(),
          registered_by: req.user.id,
          notes: req.body.notes ?? null,
        },
      });
      await audit(tx, {
        userId: req.user.id,
        action: "registrar_entrada",
        entity: "visita",
        entityId: visit.id,
        payload: { statusAnterior: null, statusNovo: "em_andamento" },
      });
      return visit;
    });
    res.status(201).json(present(row));
  }),
);

router.patch("/:id/saida", requirePerm("modulo.visitas"), asyncHandler(async (req, res) => {
  const current = await prisma.visits.findUnique({ where: { id: req.params.id } });
  if (!current) notFound("Visita não encontrada.");
  if (!current.arrived_at) throw new HttpError(409, "A entrada ainda não foi registrada.");
  if (current.left_at) throw new HttpError(409, "A saída já foi registrada.");
  if (current.status !== "em_andamento") throw new HttpError(409, "A visita não está em andamento.");

  const row = await prisma.$transaction(async (tx) => {
    const changed = await tx.visits.updateMany({
      where: { id: current.id, status: "em_andamento", arrived_at: { not: null }, left_at: null },
      data: { left_at: new Date(), status: "realizada" },
    });
    if (changed.count !== 1) throw new HttpError(409, "O status da visita foi alterado por outro usuário.");
    const visit = await tx.visits.findUnique({ where: { id: current.id } });
    await audit(tx, {
      userId: req.user.id,
      action: "registrar_saida",
      entity: "visita",
      entityId: current.id,
      payload: { statusAnterior: "em_andamento", statusNovo: "realizada" },
    });
    return visit;
  });
  res.json(present(row));
}));

export default router;
