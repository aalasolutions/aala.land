import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { BYOK_PROVIDERS, type ByokProviderName } from '../ai-provider';

export class ListAiModelsDto {
  @ApiProperty({ enum: BYOK_PROVIDERS })
  @IsIn(BYOK_PROVIDERS)
  provider: ByokProviderName;

  @ApiProperty({
    required: false,
    description: 'Omit to list models for the stored key of the same provider',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(500)
  apiKey?: string;
}
