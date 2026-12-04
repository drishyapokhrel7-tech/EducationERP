import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { CreateRoomDto } from "./dto/create-room.dto";
import { UpdateRoomDto } from "./dto/update-room.dto";
import { CreatePeriodDto } from "./dto/create-period.dto";
import { UpdatePeriodDto } from "./dto/update-period.dto";
import { CreateTeachingAssignmentDto } from "./dto/create-teaching-assignment.dto";
import { UpdateTeachingAssignmentDto } from "./dto/update-teaching-assignment.dto";
import { CreateClassScheduleDto } from "./dto/create-class-schedule.dto";
import { UpdateClassScheduleDto } from "./dto/update-class-schedule.dto";
import { CreateSubstituteAssignmentDto } from "./dto/create-substitute-assignment.dto";
import { ListSubstituteAssignmentsQueryDto } from "./dto/list-substitute-assignments.dto";
import { assertNoDependents } from "../../common/assert-no-dependents";
import { paginate } from "../../common/pagination";
import { codeOrNext } from "../../common/next-code";

/**
 * Same FK-vs-RLS parent-guard pattern as every prior slice's service.
 * ClassSchedule additionally denormalizes sectionId/teacherId off its
 * teachingAssignment so Postgres's own unique constraints (see the
 * schema comment on ClassSchedule) can enforce "no double-booking" —
 * this service pre-checks those same three dimensions before insert so
 * a conflict comes back as a specific 409 message, not a raw constraint
 * violation.
 */
@Injectable()
export class TimetableService {
  constructor(private readonly prisma: PrismaService) {}

  listRooms(organizationId: string) {
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.room.findMany({ where: { organizationId, deletedAt: null } }),
    );
  }

  async createRoom(organizationId: string, dto: CreateRoomDto) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      const campus = await tx.campus.findUnique({ where: { id: dto.campusId } });
      if (!campus) throw new NotFoundException("Campus not found");
      return tx.room.create({
        data: {
          organizationId,
          campusId: dto.campusId,
          name: dto.name,
          code: await codeOrNext(dto.code, tx.room, { campusId: dto.campusId }, "RM"),
          capacity: dto.capacity,
          roomType: dto.roomType,
        },
      });
    });
  }

  async updateRoom(organizationId: string, id: string, dto: UpdateRoomDto) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      await this.loadRoom(tx, organizationId, id);
      if (dto.campusId) {
        const campus = await tx.campus.findUnique({ where: { id: dto.campusId } });
        if (!campus) throw new NotFoundException("Campus not found");
      }
      return tx.room.update({ where: { id }, data: dto });
    });
  }

  // Hard-delete, guarded — Room does have a deletedAt column (used
  // elsewhere for soft-archival), but this endpoint intentionally does
  // not touch it: a real delete here is only permitted once nothing
  // still references the room.
  async deleteRoom(organizationId: string, id: string) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      await this.loadRoom(tx, organizationId, id);
      await assertNoDependents(
        [
          tx.examRoom.count({ where: { roomId: id } }),
          tx.classSchedule.count({ where: { roomId: id } }),
        ],
        "room",
      );
      await tx.room.delete({ where: { id } });
      return { deleted: true };
    });
  }

  private async loadRoom(tx: PrismaClient, organizationId: string, id: string) {
    const room = await tx.room.findUnique({ where: { id } });
    if (!room || room.organizationId !== organizationId || room.deletedAt) throw new NotFoundException("Room not found");
    return room;
  }

  listPeriods(organizationId: string) {
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.period.findMany({ where: { organizationId }, orderBy: { sequence: "asc" } }),
    );
  }

  createPeriod(organizationId: string, dto: CreatePeriodDto) {
    return this.prisma.withTenant(organizationId, async (tx) =>
      tx.period.create({
        data: {
          organizationId,
          name: dto.name,
          code: await codeOrNext(dto.code, tx.period, { organizationId }, "PRD"),
          sequence: dto.sequence,
          startTime: dto.startTime,
          endTime: dto.endTime,
        },
      }),
    );
  }

  async updatePeriod(organizationId: string, id: string, dto: UpdatePeriodDto) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      await this.loadPeriod(tx, organizationId, id);
      return tx.period.update({ where: { id }, data: dto });
    });
  }

  async deletePeriod(organizationId: string, id: string) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      await this.loadPeriod(tx, organizationId, id);
      await assertNoDependents([tx.classSchedule.count({ where: { periodId: id } })], "period");
      await tx.period.delete({ where: { id } });
      return { deleted: true };
    });
  }

  private async loadPeriod(tx: PrismaClient, organizationId: string, id: string) {
    const period = await tx.period.findUnique({ where: { id } });
    if (!period || period.organizationId !== organizationId) throw new NotFoundException("Period not found");
    return period;
  }

  listTeachingAssignments(organizationId: string) {
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.teachingAssignment.findMany({
        where: { organizationId },
        include: { employee: true, subject: true, section: true, program: true, semester: true },
        orderBy: [{ employee: { firstName: "asc" } }, { employee: { lastName: "asc" } }],
      }),
    );
  }

  async createTeachingAssignment(organizationId: string, dto: CreateTeachingAssignmentDto) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      const [employee, subject, section, semester] = await Promise.all([
        tx.employee.findUnique({ where: { id: dto.employeeId } }),
        tx.subject.findUnique({ where: { id: dto.subjectId } }),
        dto.sectionId ? tx.section.findUnique({ where: { id: dto.sectionId } }) : null,
        tx.semester.findUnique({ where: { id: dto.semesterId } }),
      ]);
      if (!employee) throw new NotFoundException("Employee not found");
      if (!subject) throw new NotFoundException("Subject not found");
      if (dto.sectionId && !section) throw new NotFoundException("Section not found");
      if (!semester) throw new NotFoundException("Semester not found");

      // Section, when given, is authoritative for which program this
      // assignment belongs to — programId is only ever taken from the
      // request when there's no section to derive it from.
      let programId: string;
      if (section) {
        programId = section.programId;
      } else {
        if (!dto.programId) throw new BadRequestException("programId is required when no sectionId is given");
        const program = await tx.program.findUnique({ where: { id: dto.programId } });
        if (!program || program.organizationId !== organizationId) throw new NotFoundException("Program not found");
        programId = dto.programId;
      }

      // "One teacher per subject+semester" — enforced by a real unique
      // index when there's a section (sectionId_subjectId_semesterId);
      // Postgres treats every NULL sectionId as distinct from every
      // other, so that index doesn't apply between section-less rows —
      // this manual check covers exactly that case instead, keyed on
      // programId since there's no section to key on.
      const existing = dto.sectionId
        ? await tx.teachingAssignment.findUnique({
            where: {
              sectionId_subjectId_semesterId: {
                sectionId: dto.sectionId,
                subjectId: dto.subjectId,
                semesterId: dto.semesterId,
              },
            },
          })
        : await tx.teachingAssignment.findFirst({
            where: { sectionId: null, programId, subjectId: dto.subjectId, semesterId: dto.semesterId },
          });
      if (existing) {
        throw new ConflictException(
          dto.sectionId
            ? "This section already has a teacher assigned for this subject and semester"
            : "This program already has a teacher assigned for this subject and semester",
        );
      }

      return tx.teachingAssignment.create({
        data: {
          organizationId,
          employeeId: dto.employeeId,
          subjectId: dto.subjectId,
          sectionId: dto.sectionId,
          programId,
          semesterId: dto.semesterId,
        },
      });
    });
  }

  private async loadTeachingAssignment(tx: PrismaClient, organizationId: string, id: string) {
    const assignment = await tx.teachingAssignment.findUnique({ where: { id } });
    if (!assignment || assignment.organizationId !== organizationId) throw new NotFoundException("Teaching assignment not found");
    return assignment;
  }

  async updateTeachingAssignment(organizationId: string, id: string, dto: UpdateTeachingAssignmentDto) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      const current = await this.loadTeachingAssignment(tx, organizationId, id);
      const [employee, subject, section, semester] = await Promise.all([
        dto.employeeId ? tx.employee.findUnique({ where: { id: dto.employeeId } }) : null,
        dto.subjectId ? tx.subject.findUnique({ where: { id: dto.subjectId } }) : null,
        dto.sectionId ? tx.section.findUnique({ where: { id: dto.sectionId } }) : null,
        dto.semesterId ? tx.semester.findUnique({ where: { id: dto.semesterId } }) : null,
      ]);
      if (dto.employeeId && !employee) throw new NotFoundException("Employee not found");
      if (dto.subjectId && !subject) throw new NotFoundException("Subject not found");
      if (dto.sectionId && !section) throw new NotFoundException("Section not found");
      if (dto.semesterId && !semester) throw new NotFoundException("Semester not found");

      const sectionId = dto.sectionId ?? current.sectionId;
      const subjectId = dto.subjectId ?? current.subjectId;
      const semesterId = dto.semesterId ?? current.semesterId;
      // A newly-given section is authoritative for programId, same as
      // create; otherwise keep whatever program this assignment
      // already has (there's no "clear back to section-less" path via
      // update, same as every other field here).
      const programId = section ? section.programId : (dto.programId ?? current.programId);

      if (sectionId !== current.sectionId || subjectId !== current.subjectId || semesterId !== current.semesterId) {
        const conflict = sectionId
          ? await tx.teachingAssignment.findUnique({
              where: { sectionId_subjectId_semesterId: { sectionId, subjectId, semesterId } },
            })
          : await tx.teachingAssignment.findFirst({
              where: { sectionId: null, programId, subjectId, semesterId },
            });
        if (conflict && conflict.id !== id) {
          throw new ConflictException(
            sectionId
              ? "This section already has a teacher assigned for this subject and semester"
              : "This program already has a teacher assigned for this subject and semester",
          );
        }
      }

      return tx.teachingAssignment.update({
        where: { id },
        data: {
          employeeId: dto.employeeId,
          subjectId: dto.subjectId,
          sectionId: dto.sectionId,
          programId,
          semesterId: dto.semesterId,
        },
        include: { employee: true, subject: true, section: true, program: true, semester: true },
      });
    });
  }

  // A teaching assignment sits under a lot of real content once a semester
  // is underway (lesson plans, assignments, knowledge checks, course
  // modules, announcements, discussion topics), on top of the class
  // schedule entries built from it — every one of those gets checked,
  // not just the schedule.
  async deleteTeachingAssignment(organizationId: string, id: string) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      await this.loadTeachingAssignment(tx, organizationId, id);
      await assertNoDependents(
        [
          tx.classSchedule.count({ where: { teachingAssignmentId: id } }),
          tx.lessonPlan.count({ where: { teachingAssignmentId: id } }),
          tx.assignment.count({ where: { teachingAssignmentId: id } }),
          tx.knowledgeCheck.count({ where: { teachingAssignmentId: id } }),
          tx.courseModule.count({ where: { teachingAssignmentId: id } }),
          tx.announcement.count({ where: { teachingAssignmentId: id } }),
          tx.discussionTopic.count({ where: { teachingAssignmentId: id } }),
        ],
        "teaching assignment",
      );
      await tx.teachingAssignment.delete({ where: { id } });
      return { deleted: true };
    });
  }

  listClassSchedules(organizationId: string) {
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.classSchedule.findMany({
        where: { organizationId },
        include: {
          room: true,
          period: true,
          section: true,
          teacher: true,
          teachingAssignment: { include: { subject: true, program: true } },
        },
        orderBy: [{ dayOfWeek: "asc" }, { period: { sequence: "asc" } }],
      }),
    );
  }

  async createClassSchedule(organizationId: string, dto: CreateClassScheduleDto) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      const [teachingAssignment, room, period] = await Promise.all([
        tx.teachingAssignment.findUnique({ where: { id: dto.teachingAssignmentId } }),
        tx.room.findUnique({ where: { id: dto.roomId } }),
        tx.period.findUnique({ where: { id: dto.periodId } }),
      ]);
      if (!teachingAssignment) throw new NotFoundException("Teaching assignment not found");
      if (!room) throw new NotFoundException("Room not found");
      if (!period) throw new NotFoundException("Period not found");

      const { semesterId, sectionId, programId, employeeId: teacherId } = teachingAssignment;

      // The section-slot check is keyed on programId instead when
      // there's no section — a section-less program's one cohort
      // still can't be double-booked, it's just not expressible as
      // "the same section" when there isn't one.
      const [roomConflict, sectionConflict, teacherConflict] = await Promise.all([
        tx.classSchedule.findFirst({
          where: { semesterId, roomId: dto.roomId, dayOfWeek: dto.dayOfWeek, periodId: dto.periodId },
        }),
        sectionId
          ? tx.classSchedule.findFirst({
              where: { semesterId, sectionId, dayOfWeek: dto.dayOfWeek, periodId: dto.periodId },
            })
          : tx.classSchedule.findFirst({
              where: {
                semesterId,
                sectionId: null,
                dayOfWeek: dto.dayOfWeek,
                periodId: dto.periodId,
                teachingAssignment: { programId },
              },
            }),
        tx.classSchedule.findFirst({
          where: { semesterId, teacherId, dayOfWeek: dto.dayOfWeek, periodId: dto.periodId },
        }),
      ]);
      if (roomConflict) throw new ConflictException("Room is already booked for this day and period");
      if (sectionConflict) {
        throw new ConflictException(
          sectionId ? "Section already has a class in this day and period" : "Program already has a class in this day and period",
        );
      }
      if (teacherConflict) throw new ConflictException("Teacher is already teaching another class in this day and period");

      return tx.classSchedule.create({
        data: {
          organizationId,
          semesterId,
          teachingAssignmentId: dto.teachingAssignmentId,
          sectionId,
          teacherId,
          roomId: dto.roomId,
          periodId: dto.periodId,
          dayOfWeek: dto.dayOfWeek,
        },
      });
    });
  }

  private async loadClassSchedule(tx: PrismaClient, organizationId: string, id: string) {
    const schedule = await tx.classSchedule.findUnique({ where: { id } });
    if (!schedule || schedule.organizationId !== organizationId) throw new NotFoundException("Schedule entry not found");
    return schedule;
  }

  // Re-derives semesterId/sectionId/teacherId from the (possibly new)
  // teaching assignment, same as createClassSchedule, and re-runs the
  // identical three double-booking checks — excluding this row's own
  // id, since updating a schedule entry in place isn't a conflict
  // with itself.
  async updateClassSchedule(organizationId: string, id: string, dto: UpdateClassScheduleDto) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      const current = await this.loadClassSchedule(tx, organizationId, id);

      const [teachingAssignment, room, period] = await Promise.all([
        dto.teachingAssignmentId
          ? tx.teachingAssignment.findUnique({ where: { id: dto.teachingAssignmentId } })
          : tx.teachingAssignment.findUnique({ where: { id: current.teachingAssignmentId } }),
        dto.roomId ? tx.room.findUnique({ where: { id: dto.roomId } }) : null,
        dto.periodId ? tx.period.findUnique({ where: { id: dto.periodId } }) : null,
      ]);
      if (!teachingAssignment) throw new NotFoundException("Teaching assignment not found");
      if (dto.roomId && !room) throw new NotFoundException("Room not found");
      if (dto.periodId && !period) throw new NotFoundException("Period not found");

      const { semesterId, sectionId, programId, employeeId: teacherId } = teachingAssignment;
      const roomId = dto.roomId ?? current.roomId;
      const periodId = dto.periodId ?? current.periodId;
      const dayOfWeek = dto.dayOfWeek ?? current.dayOfWeek;

      const [roomConflict, sectionConflict, teacherConflict] = await Promise.all([
        tx.classSchedule.findFirst({ where: { semesterId, roomId, dayOfWeek, periodId } }),
        sectionId
          ? tx.classSchedule.findFirst({ where: { semesterId, sectionId, dayOfWeek, periodId } })
          : tx.classSchedule.findFirst({
              where: { semesterId, sectionId: null, dayOfWeek, periodId, teachingAssignment: { programId } },
            }),
        tx.classSchedule.findFirst({ where: { semesterId, teacherId, dayOfWeek, periodId } }),
      ]);
      if (roomConflict && roomConflict.id !== id) throw new ConflictException("Room is already booked for this day and period");
      if (sectionConflict && sectionConflict.id !== id) {
        throw new ConflictException(
          sectionId ? "Section already has a class in this day and period" : "Program already has a class in this day and period",
        );
      }
      if (teacherConflict && teacherConflict.id !== id) {
        throw new ConflictException("Teacher is already teaching another class in this day and period");
      }

      return tx.classSchedule.update({
        where: { id },
        data: {
          semesterId,
          teachingAssignmentId: dto.teachingAssignmentId,
          sectionId,
          teacherId,
          roomId: dto.roomId,
          periodId: dto.periodId,
          dayOfWeek: dto.dayOfWeek,
        },
        include: { room: true, period: true, section: true, teacher: true, teachingAssignment: { include: { subject: true } } },
      });
    });
  }

  async deleteClassSchedule(organizationId: string, id: string) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      await this.loadClassSchedule(tx, organizationId, id);
      await assertNoDependents(
        [
          tx.attendanceSession.count({ where: { classScheduleId: id } }),
          tx.classSession.count({ where: { classScheduleId: id } }),
        ],
        "schedule entry",
      );
      await tx.classSchedule.delete({ where: { id } });
      return { deleted: true };
    });
  }

  // ── Substitute teacher assignment ────────────────────────────────
  //
  // ClassSchedule is a recurring weekly template (dayOfWeek, not a
  // date) — none of this needed a new "is this teacher out today"
  // signal of its own, it reuses StaffAttendance (a day already marked
  // ABSENT/ON_LEAVE) and LeaveRequest (an APPROVED range covering the
  // date) exactly as attendance-reconciliation already treats them.

  // ISO 8601: 1=Monday..7=Sunday, matching ClassSchedule.dayOfWeek —
  // JS's own Date#getDay() is 0=Sunday..6=Saturday, so Sunday needs the
  // one remap.
  private isoDayOfWeek(date: Date): number {
    const day = date.getUTCDay();
    return day === 0 ? 7 : day;
  }

  private async absentEmployeeIds(tx: PrismaClient, organizationId: string, date: Date): Promise<Set<string>> {
    const [attendance, leaves] = await Promise.all([
      tx.staffAttendance.findMany({
        where: { organizationId, date, status: { in: ["ABSENT", "ON_LEAVE"] } },
        select: { employeeId: true },
      }),
      tx.leaveRequest.findMany({
        where: { organizationId, status: "APPROVED", startDate: { lte: date }, endDate: { gte: date } },
        select: { employeeId: true },
      }),
    ]);
    return new Set([...attendance.map((a) => a.employeeId), ...leaves.map((l) => l.employeeId)]);
  }

  // The actual "who needs covering today" view — every scheduled period
  // for a teacher marked absent/on-leave that date, with whatever
  // substitute (if any) is already assigned to it.
  async listAbsentTeacherSlots(organizationId: string, dateStr: string) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      const date = new Date(dateStr);
      const dayOfWeek = this.isoDayOfWeek(date);
      const absentIds = await this.absentEmployeeIds(tx, organizationId, date);
      if (absentIds.size === 0) return [];

      const schedules = await tx.classSchedule.findMany({
        where: {
          organizationId,
          dayOfWeek,
          teacherId: { in: Array.from(absentIds) },
          semester: { startDate: { lte: date }, endDate: { gte: date } },
        },
        include: {
          period: true,
          room: true,
          teacher: true,
          section: true,
          teachingAssignment: { include: { subject: true, program: true } },
          substituteAssignments: { where: { date }, include: { substituteEmployee: true } },
        },
        orderBy: { period: { sequence: "asc" } },
      });

      return schedules.map(({ substituteAssignments, ...schedule }) => ({
        ...schedule,
        existingAssignment: substituteAssignments[0] ?? null,
      }));
    });
  }

  // Candidates for one slot: any teacher in the org, minus the regular
  // teacher, minus anyone absent/on-leave that date, minus anyone
  // already teaching (or already substituting) at that exact
  // day+period in the same semester — the same "who's actually free"
  // check createClassSchedule already runs, just against candidates
  // instead of a single proposed booking.
  async listAvailableSubstitutes(organizationId: string, classScheduleId: string, dateStr: string) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      const schedule = await this.loadClassSchedule(tx, organizationId, classScheduleId);
      const date = new Date(dateStr);
      const absentIds = await this.absentEmployeeIds(tx, organizationId, date);

      const busy = await tx.classSchedule.findMany({
        where: { semesterId: schedule.semesterId, dayOfWeek: schedule.dayOfWeek, periodId: schedule.periodId },
        select: { teacherId: true },
      });
      const excludeIds = new Set([schedule.teacherId, ...absentIds, ...busy.map((b) => b.teacherId)]);

      // "Already teaches something" alone would miss a just-hired
      // teacher with no assignment yet — OR'd with a TeacherProfile and
      // with the seeded "Teacher" staff type (StaffType.name is
      // admin-editable free text everywhere else in this app, but this
      // project's own DEFAULT_STAFF_TYPES seeds it under that exact
      // name for every org, same convention the Staff Type -> Designation
      // cascade already relies on).
      return tx.employee.findMany({
        where: {
          organizationId,
          deletedAt: null,
          id: { notIn: Array.from(excludeIds) },
          OR: [
            { teachingAssignments: { some: {} } },
            { teacherProfile: { isNot: null } },
            { designation: { staffType: { name: { equals: "Teacher", mode: "insensitive" } } } },
          ],
        },
        select: { id: true, firstName: true, middleName: true, lastName: true, employeeCode: true },
        orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
      });
    });
  }

  // Upsert-by-slot, not a plain create — reassigning a substitute for
  // the same classScheduleId+date (@@unique) is an edit to that one
  // row, not a second row racing the first.
  async createSubstituteAssignment(organizationId: string, dto: CreateSubstituteAssignmentDto) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      const schedule = await this.loadClassSchedule(tx, organizationId, dto.classScheduleId);
      const substitute = await tx.employee.findUnique({ where: { id: dto.substituteEmployeeId } });
      if (!substitute || substitute.organizationId !== organizationId) throw new NotFoundException("Substitute employee not found");
      if (dto.substituteEmployeeId === schedule.teacherId) {
        throw new BadRequestException("The substitute can't be the same as the regularly scheduled teacher");
      }

      const date = new Date(dto.date);
      const absentIds = await this.absentEmployeeIds(tx, organizationId, date);
      if (absentIds.has(dto.substituteEmployeeId)) {
        throw new ConflictException("This employee is marked absent or on leave that date");
      }
      const busy = await tx.classSchedule.findFirst({
        where: { semesterId: schedule.semesterId, dayOfWeek: schedule.dayOfWeek, periodId: schedule.periodId, teacherId: dto.substituteEmployeeId },
      });
      if (busy) throw new ConflictException("This employee is already teaching another class in this day and period");

      return tx.substituteAssignment.upsert({
        where: { classScheduleId_date: { classScheduleId: dto.classScheduleId, date } },
        update: { substituteEmployeeId: dto.substituteEmployeeId, notes: dto.notes },
        create: {
          organizationId,
          classScheduleId: dto.classScheduleId,
          date,
          substituteEmployeeId: dto.substituteEmployeeId,
          notes: dto.notes,
        },
        include: {
          substituteEmployee: true,
          classSchedule: {
            include: { period: true, teacher: true, section: true, teachingAssignment: { include: { subject: true, program: true } } },
          },
        },
      });
    });
  }

  // Org-wide, filterable, paginated — the review/history list behind
  // the day-of picker, same shape as every other bulk-action list in
  // this app.
  listSubstituteAssignments(organizationId: string, filters: ListSubstituteAssignmentsQueryDto) {
    return this.prisma.withTenant(organizationId, (tx) => {
      const where = {
        organizationId,
        ...(filters.date ? { date: new Date(filters.date) } : {}),
        ...(filters.employeeId ? { substituteEmployeeId: filters.employeeId } : {}),
      };
      return paginate(
        () =>
          tx.substituteAssignment.findMany({
            where,
            include: {
              substituteEmployee: true,
              classSchedule: {
                include: { period: true, teacher: true, section: true, teachingAssignment: { include: { subject: true, program: true } } },
              },
            },
            orderBy: { date: "desc" },
            skip: ((filters.page ?? 1) - 1) * (filters.pageSize ?? 25),
            take: filters.pageSize ?? 25,
          }),
        () => tx.substituteAssignment.count({ where }),
        filters.page ?? 1,
        filters.pageSize ?? 25,
      );
    });
  }

  async deleteSubstituteAssignment(organizationId: string, id: string) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      const row = await tx.substituteAssignment.findUnique({ where: { id } });
      if (!row || row.organizationId !== organizationId) throw new NotFoundException("Substitute assignment not found");
      await tx.substituteAssignment.delete({ where: { id } });
      return { deleted: true };
    });
  }
}
