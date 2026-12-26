import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';

interface ExceptionResponseObject {
  message?: string | string[];
  code?: string;
}

function isExceptionResponseObject(
  value: unknown,
): value is ExceptionResponseObject {
  return typeof value === 'object' && value !== null;
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      const meta = exception.meta ? ` ${JSON.stringify(exception.meta)}` : '';
      this.logger.warn(
        `Prisma error ${exception.code}: ${exception.message}${meta}`,
      );
      if (exception.code === 'P2003') {
        response.status(HttpStatus.BAD_REQUEST).json({
          statusCode: HttpStatus.BAD_REQUEST,
          timestamp: new Date().toISOString(),
          path: request.url,
          message: 'Некорректные данные (ссылка на объект)',
        });
        return;
      }
    }

    const status: number =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    if (status === Number(HttpStatus.INTERNAL_SERVER_ERROR)) {
      this.logger.error(
        `${request.method} ${request.url} 500: ${exception instanceof Error ? exception.message : String(exception)}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    }

    const rawResponse =
      exception instanceof HttpException
        ? exception.getResponse()
        : 'Internal server error';

    let message: string | string[] | object = 'Internal server error';
    let code: string | undefined;

    if (typeof rawResponse === 'string') {
      message = rawResponse;
    } else if (isExceptionResponseObject(rawResponse)) {
      message = rawResponse.message ?? rawResponse;
      if (typeof rawResponse.code === 'string') {
        code = rawResponse.code;
      }
    }

    const body: Record<string, unknown> = {
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: request.url,
      message,
    };

    if (code) {
      body.code = code;
    }

    response.status(status).json(body);
  }
}
