import type { CourseDifficulty, Module } from './database.types.ts'

export const COURSE_DIFFICULTIES: CourseDifficulty[] = ['Beginner', 'Intermediate', 'Advanced']

export function normalizeDifficulty(raw: string | null | undefined): CourseDifficulty | null {
  if (!raw) return null
  const val = raw.trim().toLowerCase()
  if (val === 'beginner') return 'Beginner'
  if (val === 'intermediate') return 'Intermediate'
  if (val === 'advanced') return 'Advanced'
  return null
}

/**
 * Resolves the course difficulty: uses explicit DB column if set, otherwise infers a sensible
 * default from title/description cues or lesson count & quiz requirements.
 */
export function resolveCourseDifficulty(
  explicit: string | null | undefined,
  title: string,
  description: string | null,
  lessons: Module[],
): CourseDifficulty {
  const normalized = normalizeDifficulty(explicit)
  if (normalized) return normalized

  const text = `${title} ${description ?? ''}`.toLowerCase()
  if (/\b(advanced|expert|master|architecture|audit|executive|deep dive)\b/.test(text)) {
    return 'Advanced'
  }
  if (/\b(intermediate|workflow|operations|management|compliance|assessment)\b/.test(text)) {
    return 'Intermediate'
  }
  if (lessons.length >= 6 || lessons.filter((l) => l.quiz_required).length >= 3) {
    return 'Advanced'
  }
  if (lessons.length >= 3 || lessons.some((l) => l.quiz_required)) {
    return 'Intermediate'
  }
  return 'Beginner'
}

export interface CatalogFilterCriteria {
  search: string
  category: string
  difficulty: 'All' | CourseDifficulty
  status?: 'All' | 'In progress' | 'Completed' | 'Not started'
}

export function filterCatalogCourses<
  T extends {
    title: string
    category: string
    difficulty: CourseDifficulty
    description?: string | null
    progress: { status: 'not-started' | 'in-progress' | 'completed' }
  },
>(items: T[], criteria: CatalogFilterCriteria): T[] {
  const q = criteria.search.trim().toLowerCase()
  const statusChoice = criteria.status ?? 'All'

  return items.filter((c) => {
    const matchesCategory = criteria.category === 'All' || c.category === criteria.category
    const matchesDifficulty = criteria.difficulty === 'All' || c.difficulty === criteria.difficulty
    const matchesStatus =
      statusChoice === 'All' ||
      (statusChoice === 'In progress' && c.progress.status === 'in-progress') ||
      (statusChoice === 'Completed' && c.progress.status === 'completed') ||
      (statusChoice === 'Not started' && c.progress.status === 'not-started')

    const searchable = `${c.title} ${c.category} ${c.difficulty} ${c.description ?? ''}`.toLowerCase()
    const matchesSearch = !q || searchable.includes(q)

    return matchesCategory && matchesDifficulty && matchesStatus && matchesSearch
  })
}

export interface CourseVisibilityItem {
  dbId: number | null
  category: string
  isPublished: boolean
  lessons: Array<{ department: string }>
}

/**
 * Selects courses that belong in the public Course Catalog ("Courses"):
 * - Every published course created in Admin (regardless of category/department or whether lessons are added yet)
 * - Plus any non-empty virtual fallback courses when modules aren't linked to a DB course yet
 */
export function selectAdminCatalogCourses<T extends CourseVisibilityItem>(courses: T[]): T[] {
  return courses.filter((c) => {
    if (c.dbId !== null) return c.isPublished
    return c.lessons.length > 0
  })
}

/**
 * Selects courses for an employee's personal track (Dashboard / My Modules):
 * General + employee's department + explicitly assigned courses, with at least one lesson.
 */
export function selectEmployeeTrackCourses<T extends CourseVisibilityItem>(
  courses: T[],
  department: string,
  assignedCourseIds: Set<number>,
): T[] {
  return courses.filter((c) => {
    if (c.dbId !== null && !c.isPublished) return false
    if (c.lessons.length === 0) return false
    if (c.dbId !== null && assignedCourseIds.has(c.dbId)) return true
    return (
      c.category === 'General' ||
      c.category === department ||
      c.lessons.some((l) => l.department === 'General' || l.department === department)
    )
  })
}

