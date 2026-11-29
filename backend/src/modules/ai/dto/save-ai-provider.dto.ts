import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { BYOK_PROVIDERS, type ByokProviderName } from '../ai-provider';

export class SaveAiProviderDto {
  @ApiProperty({ enum: BYOK_PROVIDERS })
  @IsIn(BYOK_PROVIDERS)
  provider: ByokProviderName;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  model: string;

  @ApiProperty({
    required: false,
    description: 'Required on a first save or a provider change',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(500)
  apiKey?: string;
}
