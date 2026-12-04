import { ApiProperty } from '@nestjs/swagger';
import {
  Equals,
  IsNotEmpty,
  IsString,
  MaxLength,
  ValidateBy,
  ValidateIf,
} from 'class-validator';

export class PlaceAnswerDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @ValidateBy(
    {
      name: 'oneChoice',
      validator: {
        validate: (_, args) => {
          const answer = args!.object as PlaceAnswerDto;
          return (answer.use === undefined) !== (answer.addAsNew === undefined);
        },
      },
    },
    { message: 'Send either use or addAsNew.' },
  )
  questionId: string;

  @ApiProperty({ required: false, description: 'Id of an offered suggestion' })
  @ValidateIf((answer: PlaceAnswerDto) => answer.use !== undefined)
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  use?: string;

  @ApiProperty({ required: false, enum: [true] })
  @ValidateIf((answer: PlaceAnswerDto) => answer.addAsNew !== undefined)
  @Equals(true)
  addAsNew?: true;
}

// One JSON text field of the multipart body; anything unreadable stays a string, which IsArray refuses.
export function parseAnswers({ value }: { value: unknown }): unknown {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > ANSWERS_MAX_LENGTH) return '';
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return '';
    return parsed.map((item: unknown) =>
      Object.assign(
        new PlaceAnswerDto(),
        typeof item === 'object' && !Array.isArray(item) ? item : {},
      ),
    );
  } catch {
    return '';
  }
}

export const ANSWERS_MAX = 5000;
export const ANSWERS_MAX_LENGTH = 1_000_000;
export const ANSWERS_UNREADABLE = 'The answers could not be read.';
