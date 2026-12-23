import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Body for `POST /groups/:id/videos`.
 *
 * `url` is only checked for shape here; `parseVideoLink` decides whether it is
 * an acceptable http(s) link and which provider it belongs to.
 */
export class AddGroupVideoDto {
  @ApiProperty({ example: 'https://youtu.be/dQw4w9WgXcQ' })
  @IsString()
  @MinLength(8)
  @MaxLength(2048)
  url: string;

  @ApiPropertyOptional({ example: 'Sunday final highlights' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  title?: string;

  @ApiPropertyOptional({ example: 'Goals from the 3–2 win' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;
}
