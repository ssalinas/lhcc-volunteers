import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { setAvailabilityStatusSchema, setAvailabilityCommentSchema, idSchema } from '@lhcc/shared';
import { requireAdmin, requireAuth } from '../../auth/plugin.js';
import * as availabilityService from './service.js';
import { getAvailabilityGrid } from '../scheduling/availabilityGaps.js';

function toDto(e: { id: string; userId: string; startDate: string; endDate: string; status: string; comment: string | null; createdAt: Date }) {
  return {
    id: e.id,
    userId: e.userId,
    startDate: e.startDate,
    endDate: e.endDate,
    status: e.status as 'available' | 'unavailable',
    comment: e.comment,
    createdAt: e.createdAt.toISOString(),
  };
}

const dateParam = z.object({ date: z.string().date() });

export const availabilityRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/api/availability/me', async (request) => {
    const session = await requireAuth(request);
    const entries = await availabilityService.listForUser(session.user.id);
    return entries.map(toDto);
  });

  app.put(
    '/api/availability/me/dates/:date',
    { schema: { params: dateParam, body: setAvailabilityStatusSchema } },
    async (request) => {
      const session = await requireAuth(request);
      const updated = await availabilityService.setAvailabilityForDate(
        session.user.id,
        request.params.date,
        request.body.status,
      );
      return toDto(updated);
    },
  );

  app.put(
    '/api/availability/me/dates/:date/comment',
    { schema: { params: dateParam, body: setAvailabilityCommentSchema } },
    async (request) => {
      const session = await requireAuth(request);
      return toDto(
        await availabilityService.setCommentForDate(session.user.id, request.params.date, request.body.comment),
      );
    },
  );

  app.delete(
    '/api/availability/me/dates/:date',
    { schema: { params: dateParam } },
    async (request, reply) => {
      const session = await requireAuth(request);
      await availabilityService.clearAvailabilityForDate(session.user.id, request.params.date);
      reply.status(204);
    },
  );

  // Registered before '/api/availability/:userId' for readability; Fastify's router prefers the
  // static segment regardless.
  app.get(
    '/api/admin/availability-grid',
    { schema: { querystring: z.object({ from: z.string().datetime(), to: z.string().datetime() }) } },
    async (request) => {
      await requireAdmin(request);
      return getAvailabilityGrid(new Date(request.query.from), new Date(request.query.to));
    },
  );

  app.get(
    '/api/availability/:userId',
    { schema: { params: z.object({ userId: idSchema }) } },
    async (request) => {
      await requireAdmin(request);
      const entries = await availabilityService.listForUser(request.params.userId);
      return entries.map(toDto);
    },
  );

  app.put(
    '/api/availability/:userId/dates/:date',
    { schema: { params: z.object({ userId: idSchema, date: z.string().date() }), body: setAvailabilityStatusSchema } },
    async (request) => {
      await requireAdmin(request);
      const updated = await availabilityService.setAvailabilityForDate(
        request.params.userId,
        request.params.date,
        request.body.status,
      );
      return toDto(updated);
    },
  );

  app.put(
    '/api/availability/:userId/dates/:date/comment',
    {
      schema: { params: z.object({ userId: idSchema, date: z.string().date() }), body: setAvailabilityCommentSchema },
    },
    async (request) => {
      await requireAdmin(request);
      return toDto(
        await availabilityService.setCommentForDate(request.params.userId, request.params.date, request.body.comment),
      );
    },
  );

  app.delete(
    '/api/availability/:userId/dates/:date',
    { schema: { params: z.object({ userId: idSchema, date: z.string().date() }) } },
    async (request, reply) => {
      await requireAdmin(request);
      await availabilityService.clearAvailabilityForDate(request.params.userId, request.params.date);
      reply.status(204);
    },
  );
};
