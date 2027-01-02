import type { IncomingMessage, Server } from 'http'
import { WebSocket, WebSocketServer } from 'ws'
import { getSessionUser } from './auth'
import { SESSION_COOKIE } from './config'
import type { PublicUser } from './db/types'

interface Client {
  socket: WebSocket
  token: string
  user: PublicUser
}

const clients = new Set<Client>()
let wss: WebSocketServer | null = null

function sessionCookie(header: string | undefined): string | undefined {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx === -1) continue
    const key = part.slice(0, idx).trim()
    if (key !== SESSION_COOKIE) continue
    const value = part.slice(idx + 1).trim()
    try {
      return decodeURIComponent(value)
    } catch {
      // Match cookie-parser's raw-value fallback; an invalid token fails authentication.
      return value
    }
  }
  return undefined
}

function authenticate(req: IncomingMessage): PublicUser | null {
  return getSessionUser(sessionCookie(req.headers.cookie))
}

function send(socket: WebSocket, payload: unknown): void {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload))
  }
}

export function getOnlineUserIds(): string[] {
  return [...new Set([...clients].map((c) => c.user.id))]
}

function broadcastPresence(): void {
  const online = getOnlineUserIds()
  for (const client of clients) {
    send(client.socket, { type: 'presence', online })
  }
}

export type DataScope = 'category' | 'todo' | 'subtask' | 'plan' | 'progress' | 'user' | 'meeting' | 'calendar'

/** Mirror of the desktop app's `data:changed` IPC signal: tells every client to refetch. */
export function broadcastDataChanged(scope: DataScope): void {
  for (const client of clients) {
    send(client.socket, { type: 'data:changed', scope })
  }
}

export function sendNotificationChanged(userId: string, unreadCount: number): void {
  for (const client of clients) {
    if (client.user.id === userId) {
      send(client.socket, { type: 'notification:changed', unreadCount })
    }
  }
}

type AuthedRequest = IncomingMessage & { user?: PublicUser }

export function initRealtime(server: Server): void {
  wss = new WebSocketServer({
    server,
    path: '/ws',
    verifyClient: ({ req }, cb) => {
      let user: PublicUser | null
      try {
        user = authenticate(req)
      } catch (error) {
        console.error('[realtime] WebSocket authentication failed', error)
        cb(false, 401, 'unauthorized')
        return
      }
      if (!user) {
        cb(false, 401, 'unauthorized')
        return
      }
      ;(req as AuthedRequest).user = user
      cb(true)
    }
  })

  const heartbeat = setInterval(() => {
    for (const { socket, token } of clients) {
      try {
        if (!getSessionUser(token)) socket.close(4401, 'unauthorized')
        else send(socket, { type: 'heartbeat' })
      } catch {
        socket.terminate()
      }
    }
  }, 25_000)
  heartbeat.unref()
  wss.on('close', () => clearInterval(heartbeat))

  wss.on('connection', (socket, req: AuthedRequest) => {
    const user = req.user
    if (!user) {
      socket.close(4401, 'unauthorized')
      return
    }

    const client: Client = { socket, user, token: sessionCookie(req.headers.cookie)! }
    clients.add(client)
    send(socket, { type: 'hello', user, heartbeat: true })
    broadcastPresence()

    socket.on('close', () => {
      clients.delete(client)
      broadcastPresence()
    })
    socket.on('error', () => {
      clients.delete(client)
    })
  })
}

/** Disconnect live clients after the caller revokes their stored sessions. keepToken is the session that stays valid. */
export function disconnectUser(userId: string, keepToken?: string): void {
  for (const client of clients) {
    if (client.user.id === userId && client.token !== keepToken) {
      clients.delete(client)
      client.socket.close(4401, 'unauthorized')
    }
  }
  broadcastPresence()
}
