/**
 * DTO для обертки возвращаемых списков
 */
export class PaginateDto<T> {
  data: T[];
  total: number;
  page?: number;
  limit?: number;
}
