import {
  Body,
  ClassSerializerInterceptor,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { FiltersDto } from '../../common/models/filters.dto';
import { GlobalRole } from '../../common/models/global-role.enum';
import { Roles } from '../../core/decorators/roles.decorator';
import { RolesGuard } from '../../core/guards/roles.guard';
import { CreateTokenDto } from './models/create-token.dto';
import { TokenResponseDto } from './models/token-response.dto';
import { TokensPaginateDto } from './models/tokens-paginate.dto';
import { UpdateTokenDto } from './models/update-token.dto';
import { TokensService } from './services/tokens.service';

/**
 * Контроллер для управления API токенами.
 * Доступен только администраторам.
 */
@ApiTags('Управление токенами')
@ApiBearerAuth()
@Controller('api/v1/admin/tokens')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(GlobalRole.ADMIN)
@UseInterceptors(ClassSerializerInterceptor)
export class TokensController {
  constructor(private readonly tokensService: TokensService) {}

  /**
   * Возвращает список всех токенов.
   */
  @Get()
  @ApiOperation({
    summary: 'Получить список токенов',
    description:
      'Возвращает пагинированный список всех зарегистрированных API токенов в системе. ' +
      'Токены используются для авторизации внешних микросервисов, пользователей или ботов. ' +
      'Можно передать параметры limit и page, а также search (происк по имени). ' +
      'Доступно только администраторам (GlobalRole.ADMIN).',
  })
  @ApiResponse({
    status: 200,
    description: 'Пагинированный список токенов',
    type: TokensPaginateDto,
  })
  async findAll(@Query() filters: FiltersDto): Promise<TokensPaginateDto> {
    const result = await this.tokensService.findAll(filters);
    return {
      data: result.data.map((t) => Object.assign(new TokenResponseDto(), t)),
      total: result.total,
    };
  }

  /**
   * Создает новый API токен.
   */
  @Post()
  @ApiOperation({
    summary: 'Создать токен',
    description:
      'Генерирует новый API токен и сохраняет его в базу данных. ' +
      'Ожидает передачу имени токена (опционально). ' +
      'Возвращает созданный объект токена со сгенерированной строкой (token), ' +
      'которую нужно передавать в заголовке Authorization: Bearer <token>.',
  })
  @ApiResponse({
    status: 201,
    description: 'Токен успешно создан',
    type: TokenResponseDto,
  })
  async create(@Body() dto: CreateTokenDto): Promise<TokenResponseDto> {
    const token = await this.tokensService.create(dto);
    return Object.assign(new TokenResponseDto(), token);
  }

  /**
   * Получает детальную информацию о токене.
   */
  @Get(':id')
  @ApiOperation({
    summary: 'Получить детали токена',
    description:
      'Возвращает полную информацию о конкретном токене по его уникальному ID. ' +
      'Вернет 404, если токен не найден.',
  })
  @ApiResponse({
    status: 200,
    description: 'Информация о токене',
    type: TokenResponseDto,
  })
  async findOne(@Param('id') id: string): Promise<TokenResponseDto> {
    const token = await this.tokensService.findOne(id);
    return Object.assign(new TokenResponseDto(), token);
  }

  /**
   * Обновляет существующий токен.
   */
  @Put(':id')
  @ApiOperation({
    summary: 'Обновить токен',
    description:
      'Обновляет информацию существующего токена. ' +
      'Позволяет изменить имя (name) или статус активности (isActive), ' +
      'чтобы временно приостановить доступ по этому токену без его удаления.',
  })
  @ApiResponse({
    status: 200,
    description: 'Токен успешно обновлен',
    type: TokenResponseDto,
  })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateTokenDto,
  ): Promise<TokenResponseDto> {
    const token = await this.tokensService.update(id, dto);
    return Object.assign(new TokenResponseDto(), token);
  }

  /**
   * Удаляет токен.
   */
  @Delete(':id')
  @ApiOperation({
    summary: 'Удалить токен',
    description:
      'Безвозвратно удаляет API токен(ID) из системы. ' +
      'Все запросы, которые используют этот токен, начнут получать ошибку 401 Unauthorized.',
  })
  @ApiResponse({
    status: 200,
    description: 'Токен успешно удален',
  })
  async remove(@Param('id') id: string) {
    return this.tokensService.remove(id);
  }

  /**
   * Получает статистику использования конкретного токена.
   */
  @Get(':id/statistics')
  @ApiOperation({
    summary: 'Статистика токена',
    description:
      'Возвращает статистику использования указанного API токена ' +
      '(сгруппированную по датам) за последние 30 дней. ' +
      'Полезно для построения графиков активности на фронтенде.',
  })
  @ApiResponse({
    status: 200,
    description: 'Статистика использования токена за последние 30 дней',
  })
  async getStatistics(@Param('id') id: string) {
    return this.tokensService.getStatistics(id);
  }
}
