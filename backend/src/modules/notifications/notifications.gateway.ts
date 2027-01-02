import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayInit,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  predatesPasswordChange,
  verifyAccessToken,
} from '@modules/auth/token-type';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { errorMessage } from '@shared/utils/error.util';
import { envList } from '@shared/utils/env.util';
import { User } from '../users/entities/user.entity';

const websocketCorsOrigins = envList('CORS_ORIGIN', ['http://localhost:4200']);

@WebSocketGateway({
  cors: {
    origin: websocketCorsOrigins,
    credentials: true,
  },
})
export class NotificationsGateway
  implements OnGatewayInit, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(NotificationsGateway.name);

  constructor(
    private readonly jwtService: JwtService,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
  ) {}

  afterInit(server: Server) {
    // Runs before CONNECT is sent, so the rooms are joined first.
    server.use((client, next) => {
      void this.authenticate(client).then(next);
    });
  }

  private async authenticate(client: Socket): Promise<Error | undefined> {
    try {
      const token = this.getSocketToken(client);
      const payload = await verifyAccessToken<{
        sub: string;
        companyId: string;
        exp?: number;
        iat?: number;
      }>(this.jwtService, token);
      const user = await this.usersRepository.findOne({
        where: {
          id: payload.sub,
          companyId: payload.companyId,
          isActive: true,
        },
        select: {
          id: true,
          companyId: true,
          isActive: true,
          passwordChangedAt: true,
        },
      });

      if (!user) {
        throw new UnauthorizedException('User no longer exists or is inactive');
      }

      if (predatesPasswordChange(payload.iat, user.passwordChangedAt)) {
        throw new UnauthorizedException('Password changed, sign in again');
      }

      client.data = {
        userId: user.id,
        companyId: user.companyId,
        tokenExp: payload.exp,
        tokenIat: payload.iat,
      };
      await client.join(`user_${user.id}`);
      await client.join(`company_${user.companyId}`);
      this.logger.log(
        `Client connected: ${client.id}, joined user_${user.id} and company_${user.companyId}`,
      );
      return undefined;
    } catch (error) {
      const message = errorMessage(error);
      this.logger.warn(
        `Socket authentication failed for client ${client.id}: ${message}`,
      );
      return new Error('Unauthorized');
    }
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  disconnectUser(userId: string) {
    this.server?.in(`user_${userId}`).disconnectSockets(true);
  }

  disconnectCompany(companyId: string) {
    this.server?.in(`company_${companyId}`).disconnectSockets(true);
  }

  sendNotificationToUser(userId: string, notification: any) {
    this.server.to(`user_${userId}`).emit('newNotification', notification);
  }

  broadcastToCompany(companyId: string, event: string, data: any) {
    this.server.to(`company_${companyId}`).emit(event, data);
  }

  private getSocketToken(client: Socket): string {
    const token = client.handshake.auth?.token;
    if (typeof token !== 'string' || !token.trim()) {
      throw new UnauthorizedException('Missing socket auth token');
    }

    return token;
  }
}
