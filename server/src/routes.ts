import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db, DeviceRow } from './db.js';
import type {
  GetStateResponse,
  PairCompleteRequest,
  PairCompleteResponse,
  PairStartResponse,
  PutStateRequest,
  PutStateResponse,
  StateChangedEvent,
} from '@profile-bridge/shared';

type AuthedRequest = FastifyRequest & { device: DeviceRow };

const sseClients = new Map<string, Set<FastifyReply>>();

export function broadcastStateChange(groupId: string, event: StateChangedEvent): void {
  const clients = sseClients.get(groupId);
  if (!clients) return;
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const reply of clients) {
    reply.raw.write(data);
  }
}

function authHook(db: Db) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const auth = request.headers.authorization;
    if (!auth?.startsWith('Bearer ')) {
      return reply.code(401).send({ error: 'Missing bearer token', code: 'UNAUTHORIZED' });
    }
    const token = auth.slice(7);
    const device = db.getDeviceByToken(token);
    if (!device) {
      return reply.code(401).send({ error: 'Invalid token', code: 'UNAUTHORIZED' });
    }
    (request as AuthedRequest).device = device;
  };
}

export async function registerRoutes(app: FastifyInstance, db: Db): Promise<void> {
  app.post('/pair/start', async (_request, reply) => {
    const result = db.createGroup();
    const response: PairStartResponse = {
      groupId: result.groupId,
      pairingCode: result.pairingCode,
      deviceToken: result.deviceToken,
      deviceId: result.deviceId,
      expiresAt: result.expiresAt,
      passphraseSalt: result.passphraseSalt,
    };
    return reply.send(response);
  });

  app.post<{ Body: PairCompleteRequest }>('/pair/complete', async (request, reply) => {
    const { pairingCode, label } = request.body ?? {};
    if (!pairingCode || !label) {
      return reply.code(400).send({ error: 'pairingCode and label required', code: 'BAD_REQUEST' });
    }
    const result = db.completePairing(pairingCode, label);
    if (!result) {
      return reply.code(404).send({ error: 'Invalid or expired pairing code', code: 'NOT_FOUND' });
    }
    const response: PairCompleteResponse = {
      groupId: result.groupId,
      deviceToken: result.deviceToken,
      deviceId: result.deviceId,
      passphraseSalt: result.passphraseSalt,
    };
    return reply.send(response);
  });

  const authed = authHook(db);

  app.get('/state', { preHandler: authed }, async (request, reply) => {
    const { device } = request as AuthedRequest;
    const state = db.getState(device.group_id);
    const snapshots = db.getSnapshots(device.group_id);
    const response: GetStateResponse = {
      state: state
        ? {
            version: state.version,
            ciphertext: state.ciphertext,
            iv: state.iv,
            updatedAt: state.updated_at,
            updatedByDeviceId: state.updated_by_device_id,
          }
        : null,
      snapshots: snapshots.map((s) => ({
        version: s.version,
        ciphertext: s.ciphertext,
        iv: s.iv,
        updatedAt: s.updated_at,
        updatedByDeviceId: s.updated_by_device_id,
      })),
    };
    return reply.send(response);
  });

  app.put<{ Body: PutStateRequest }>('/state', { preHandler: authed }, async (request, reply) => {
    const { device } = request as AuthedRequest;
    const { expectedVersion, ciphertext, iv } = request.body ?? {};
    if (
      expectedVersion === undefined ||
      typeof ciphertext !== 'string' ||
      typeof iv !== 'string'
    ) {
      return reply.code(400).send({ error: 'expectedVersion, ciphertext, iv required', code: 'BAD_REQUEST' });
    }

    const result = db.putState(device.group_id, device.id, expectedVersion, ciphertext, iv);
    if (!result.ok) {
      return reply.code(409).send({
        error: 'Version conflict',
        code: 'VERSION_CONFLICT',
        currentVersion: result.currentVersion,
      });
    }

    const event: StateChangedEvent = {
      type: 'state_changed',
      version: result.version,
      updatedAt: result.updatedAt,
      updatedByDeviceId: device.id,
    };
    broadcastStateChange(device.group_id, event);

    const response: PutStateResponse = {
      version: result.version,
      updatedAt: result.updatedAt,
    };
    return reply.send(response);
  });

  app.get('/events', { preHandler: authed }, async (request, reply) => {
    const { device } = request as AuthedRequest;

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    reply.raw.write(': connected\n\n');

    let clients = sseClients.get(device.group_id);
    if (!clients) {
      clients = new Set();
      sseClients.set(device.group_id, clients);
    }
    clients.add(reply);

    request.raw.on('close', () => {
      clients!.delete(reply);
      if (clients!.size === 0) sseClients.delete(device.group_id);
    });

    return reply;
  });

  app.get('/devices', { preHandler: authed }, async (request, reply) => {
    const { device } = request as AuthedRequest;
    const devices = db.getDevices(device.group_id);
    return reply.send({
      devices: devices.map((d) => ({
        deviceId: d.id,
        label: d.label,
        createdAt: d.created_at,
      })),
    });
  });

  app.get('/group/salt', { preHandler: authed }, async (request, reply) => {
    const { device } = request as AuthedRequest;
    return reply.send({ salt: db.getGroupSalt(device.group_id) });
  });

  app.put<{ Body: { salt: string } }>('/group/salt', { preHandler: authed }, async (request, reply) => {
    const { device } = request as AuthedRequest;
    const { salt } = request.body ?? {};
    if (!salt || typeof salt !== 'string') {
      return reply.code(400).send({ error: 'salt required', code: 'BAD_REQUEST' });
    }
    db.setGroupSalt(device.group_id, salt);
    return reply.send({ salt: db.getGroupSalt(device.group_id) });
  });

  app.get('/health', async (_request, reply) => {
    return reply.send({ status: 'ok' });
  });
}
