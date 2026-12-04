import { BlankAsUndefined } from "../../../common/dto/blank-as-undefined";
import { IsInt, IsOptional, IsPositive, IsString, MinLength } from "class-validator";

export class CreateRoomDto {
  @IsString()
  campusId!: string;

  @IsString()
  @MinLength(1)
  name!: string;

  // Optional: left blank, the system numbers it (common/next-code.ts).
  @IsOptional()
  @BlankAsUndefined()
  @IsString()
  @MinLength(1)
  code?: string;

  @IsOptional()
  @IsInt()
  @IsPositive()
  capacity?: number;

  @IsOptional()
  @IsString()
  roomType?: string;
}
