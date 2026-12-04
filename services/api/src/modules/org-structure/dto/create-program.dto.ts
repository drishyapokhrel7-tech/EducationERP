import { BlankAsUndefined } from "../../../common/dto/blank-as-undefined";
import { IsInt, IsOptional, IsPositive, IsString, MinLength } from "class-validator";

export class CreateProgramDto {
  @IsString()
  departmentId!: string;

  @IsString()
  @MinLength(2)
  name!: string;

  // Optional: left blank, the system numbers it (common/next-code.ts).
  @IsOptional()
  @BlankAsUndefined()
  @IsString()
  @MinLength(1)
  code?: string;

  @IsOptional()
  @IsString()
  level?: string;

  @IsOptional()
  @IsInt()
  @IsPositive()
  durationSemesters?: number;

  @IsOptional()
  @IsInt()
  @IsPositive()
  creditHours?: number;

  @IsOptional()
  @IsString()
  entranceExam?: string;
}
