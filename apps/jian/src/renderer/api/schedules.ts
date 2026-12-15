import {
  type CreateScheduleData,
  createSchedule,
  deleteSchedule,
  type GetScheduleResponse,
  getSchedule,
  listSchedules,
  readScheduleHistory,
  runScheduleNow,
  type UpdateScheduleData,
  updateSchedule,
} from '@jian/protocol';
import { ensureSuccess, gatewayRequest, readJson } from './client';

export type Schedule = GetScheduleResponse;
export type ScheduleInput = CreateScheduleData['body'];
export type ScheduleChanges = UpdateScheduleData['body'];

export const schedulesApi = {
  list: (gatewayId: string, agentId: string, signal: AbortSignal) =>
    readJson(listSchedules({ ...gatewayRequest(gatewayId, signal), path: { agentId } })),
  get: (gatewayId: string, agentId: string, scheduleId: string, signal: AbortSignal) =>
    readJson(getSchedule({ ...gatewayRequest(gatewayId, signal), path: { agentId, scheduleId } })),
  create: (gatewayId: string, agentId: string, body: ScheduleInput) =>
    readJson(createSchedule({ ...gatewayRequest(gatewayId), path: { agentId }, body })),
  update: (gatewayId: string, agentId: string, scheduleId: string, body: ScheduleChanges) =>
    readJson(updateSchedule({ ...gatewayRequest(gatewayId), path: { agentId, scheduleId }, body })),
  async remove(gatewayId: string, agentId: string, scheduleId: string) {
    ensureSuccess(
      await deleteSchedule({ ...gatewayRequest(gatewayId), path: { agentId, scheduleId } }),
    );
  },
  history: (gatewayId: string, agentId: string, scheduleId: string, signal: AbortSignal) =>
    readJson(
      readScheduleHistory({ ...gatewayRequest(gatewayId, signal), path: { agentId, scheduleId } }),
    ),
  run: (gatewayId: string, agentId: string, scheduleId: string) =>
    readJson(runScheduleNow({ ...gatewayRequest(gatewayId), path: { agentId, scheduleId } })),
};
