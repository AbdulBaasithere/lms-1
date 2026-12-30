import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildTutorialListPath,
  buildTutorialPlayerPath,
  filterAdminTutorials,
} from '../src/lib/tutorialHelpers'
import type { Tutorial } from '../src/lib/database.types'

function makeTutorial(overrides: Partial<Tutorial> = {}): Tutorial {
  return {
    id: 1,
    title: 'Admin Overview Tour',
    description: 'Walkthrough of KPI cards',
    instructions: '# Overview\n1. Open Analytics',
    category_id: 1,
    thumbnail_url: null,
    video_source: 'youtube',
    video_url: 'https://youtu.be/dQw4w9WgXcQ',
    youtube_id: 'dQw4w9WgXcQ',
    duration_seconds: 120,
    departments: ['General'],
    is_published: true,
    view_count: 5,
    created_by: null,
    created_at: '2026-12-29T00:00:00.000Z',
    updated_at: '2026-12-29T00:00:00.000Z',
    ...overrides,
  }
}

test('buildTutorialPlayerPath routes employees to /app and admins to /admin', () => {
  assert.equal(buildTutorialPlayerPath(42, 'employee'), '/app/tutorials/42')
  assert.equal(buildTutorialPlayerPath(42, 'admin'), '/admin/tutorials/42')
})

test('buildTutorialListPath encodes admin tab and edit query params cleanly', () => {
  assert.equal(buildTutorialListPath('employee'), '/app/tutorials')
  assert.equal(buildTutorialListPath('admin'), '/admin/tutorials')
  assert.equal(buildTutorialListPath('admin', { tab: 'tutorials' }), '/admin/tutorials')
  assert.equal(buildTutorialListPath('admin', { tab: 'library' }), '/admin/tutorials?tab=library')
  assert.equal(buildTutorialListPath('admin', { editId: 17 }), '/admin/tutorials?edit=17')
  assert.equal(
    buildTutorialListPath('admin', { tab: 'library', editId: 17 }),
    '/admin/tutorials?tab=library&edit=17',
  )
})

test('filterAdminTutorials filters by search (including instructions), category, and publish status', () => {
  const categories = [
    { id: 1, name: 'Admin Guides' },
    { id: 2, name: 'Safety SOPs' },
  ]
  const tutorials = [
    makeTutorial({ id: 1, title: 'Analytics Walkthrough', category_id: 1, is_published: true }),
    makeTutorial({
      id: 2,
      title: 'Draft Onboarding Clip',
      category_id: 1,
      is_published: false,
      instructions: 'Secret checklist step',
      departments: ['Operations'],
    }),
    makeTutorial({
      id: 3,
      title: 'Fire Safety Drill',
      category_id: 2,
      is_published: true,
      departments: ['Warehouse'],
    }),
  ]

  assert.deepEqual(
    filterAdminTutorials(tutorials, categories, { search: '', categoryId: 'all', status: 'all' }).map((t) => t.id),
    [1, 2, 3],
  )
  assert.deepEqual(
    filterAdminTutorials(tutorials, categories, { search: '', categoryId: 'all', status: 'draft' }).map((t) => t.id),
    [2],
  )
  assert.deepEqual(
    filterAdminTutorials(tutorials, categories, { search: '', categoryId: 'all', status: 'published' }).map((t) => t.id),
    [1, 3],
  )
  assert.deepEqual(
    filterAdminTutorials(tutorials, categories, { search: 'secret checklist', categoryId: 'all', status: 'all' }).map((t) => t.id),
    [2],
  )
  assert.deepEqual(
    filterAdminTutorials(tutorials, categories, { search: 'safety sops', categoryId: 'all', status: 'all' }).map((t) => t.id),
    [3],
  )
  assert.deepEqual(
    filterAdminTutorials(tutorials, categories, { search: 'operations', categoryId: 1, status: 'draft' }).map((t) => t.id),
    [2],
  )
})
