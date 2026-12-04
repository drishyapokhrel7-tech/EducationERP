import { BlankAsUndefined } from "../../../common/dto/blank-as-undefined";
import { IsDateString, IsInt, IsString, Min, MinLength, IsOptional } from "class-validator";

export class CreateSemesterDto {
  @IsString()
  academicYearId!: string;

  @IsString()
  @MinLength(2)
  name!: string;

  // Optional: left blank, the system numbers it (common/next-code.ts).
  @IsOptional()
  @BlankAsUndefined()
  @IsString()
  @MinLength(1)
  code?: string;

  @IsInt()
  @Min(1)
  sequence!: number;

  @IsDateString()
  startDate!: string;

  @IsDateString()
  endDate!: string;
}
