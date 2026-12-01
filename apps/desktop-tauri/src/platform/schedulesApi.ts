import type { CreateScheduleRequest, ScheduleView, UpdateScheduleRequest } from '@jian/protocol';
import { request } from './gatewayApi';

const schedules = (agentId: string) => `/v1/agents/${encodeURIComponent(agentId)}/schedules`;
const schedule = (agentId: string, id: string) => `${schedules(agentId)}/${encodeURIComponent(id)}`;

export const createSchedule = (
  gatewayUrl: string,
  agentId: string,
  made: Partial<CreateScheduleRequest>,
): Promise<ScheduleView> =>
  request(gatewayUrl, schedules(agentId), { method: 'POST', body: JSON.stringify(made) });

export const updateSchedule = (
  gatewayUrl: string,
  agentId: string,
  id: string,
  change: Partial<UpdateScheduleRequest>,
): Promise<ScheduleView> =>
  request(gatewayUrl, schedule(agentId, id), { method: 'PATCH', body: JSON.stringify(change) });

export const deleteSchedule = (gatewayUrl: string, agentId: string, id: string): Promise<null> =>
  request(gatewayUrl, schedule(agentId, id), { method: 'DELETE' });
