import { BlankAsUndefined } from "../../../common/dto/blank-as-undefined";
import { IsString, MinLength, IsOptional } from "class-validator";

export class CreateDepartmentDto {
  @IsString()
  facultyId!: string;

  @IsString()
  @MinLength(2)
  name!: string;

  // Optional: left blank, the system numbers it (common/next-code.ts).
  @IsOptional()
  @BlankAsUndefined()
  @IsString()
  @MinLength(1)
  code?: string;
}
