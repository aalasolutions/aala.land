import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  ANSWERS_MAX,
  ANSWERS_UNREADABLE,
  parseAnswers,
  PlaceAnswerDto,
} from './place-answer.dto';

export class ImportBodyDto {
  @ApiProperty({
    required: false,
    description: 'Region for rows whose Region cell is blank',
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  regionCode?: string;

  @ApiProperty({
    required: false,
    type: String,
    description: 'JSON array of answers to the questions of the last preview',
  })
  @IsOptional()
  @Transform(parseAnswers)
  @IsArray({ message: ANSWERS_UNREADABLE })
  @ArrayMaxSize(ANSWERS_MAX)
  @ArrayUnique((answer: PlaceAnswerDto) => answer.questionId)
  @ValidateNested({ each: true })
  answers?: PlaceAnswerDto[];
}
