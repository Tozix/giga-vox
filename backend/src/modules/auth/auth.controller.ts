import {
  Body,
  ClassSerializerInterceptor,
  Controller,
  Get,
  Post,
  Query,
  Request,
  UnauthorizedException,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthenticatedRequest } from './models/authenticated-request.interface';
import { LoginResponseDto } from './models/login-response.dto';
import { LoginDto } from './models/login.dto';
import { ProfileResponseDto } from './models/profile-response.dto';
import { VerifyResponseDto } from './models/verify-response.dto';
import { AuthService } from './services/auth.service';

/**
 * Контроллер управления аутентификацией и профилем
 */
@ApiTags('Авторизация')
@Controller('api/v1/auth')
@UseInterceptors(ClassSerializerInterceptor)
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  /**
   * Выполняет вход администратора в систему
   */
  @Post('login')
  @ApiOperation({
    summary: 'Вход в систему',
    description:
      'Аутентификация администратора и получение JWT токена доступа.',
  })
  @ApiResponse({
    status: 200,
    description: 'Успешный вход. Возвращает токен для авторизации.',
    type: LoginResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Неверное имя пользователя или пароль.',
  })
  async login(@Body() loginDto: LoginDto): Promise<LoginResponseDto> {
    const user = await this.authService.validateAdmin(
      loginDto.username,
      loginDto.password,
    );
    if (!user) {
      throw new UnauthorizedException('Неверное имя пользователя или пароль.');
    }
    const result = await this.authService.login(user);
    return Object.assign(new LoginResponseDto(), result);
  }

  /**
   * Возвращает профиль текущего пользователя
   */
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @Get('profile')
  @ApiOperation({
    summary: 'Профиль пользователя',
    description: 'Получает информацию о текущем авторизованном пользователе.',
  })
  @ApiResponse({
    status: 200,
    description: 'Информация о профиле текущего пользователя',
    type: ProfileResponseDto,
  })
  getProfile(@Request() req: AuthenticatedRequest): ProfileResponseDto {
    return Object.assign(new ProfileResponseDto(), req.user);
  }

  /**
   * Проверяет валидность токена
   */
  @Get('verify')
  @ApiOperation({
    summary: 'Проверка токена',
    description: 'Проверяет действителен ли переданный JWT токен.',
  })
  @ApiQuery({
    name: 'token',
    required: true,
    description: 'JWT токен для проверки',
  })
  @ApiResponse({
    status: 200,
    description: 'Результат проверки токена',
    type: VerifyResponseDto,
  })
  async verify(@Query('token') token: string): Promise<VerifyResponseDto> {
    const payload = (await this.authService.validateToken(token)) as any;
    const response = new VerifyResponseDto();

    if (payload && payload.username) {
      response.valid = true;
      response.username = payload.username;
    } else {
      response.valid = false;
    }

    return response;
  }

  /**
   * Выход из системы
   */
  @Post('logout')
  @ApiOperation({
    summary: 'Выход из системы',
    description: 'Аннулирование сессии (на клиенте).',
  })
  @ApiResponse({
    status: 200,
    description: 'Успешный выход.',
  })
  async logout(): Promise<{ success: boolean }> {
    // Поскольку мы используем JWT (stateless), выход происходит путем
    // удаления токена на стороне клиента. На сервере мы просто возвращаем success.
    return { success: true };
  }
}
