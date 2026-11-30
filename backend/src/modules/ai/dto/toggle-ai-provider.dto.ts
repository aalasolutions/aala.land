import { IsBoolean } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class ToggleAiProviderDto {
  @ApiProperty()
  @IsBoolean()
  enabled: boolean;
}
