// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FriendsState } from '../../../src/shared/friends'
import type { LauncherBridge } from '../../../src/shared/ipc'
import { createFakeFriends } from '../../../src/renderer/dev/fakeFriends'
import { FriendsScreen } from '../../../src/renderer/screens/FriendsScreen'

afterEach(cleanup)

async function open() {
  const { friends, subscribe } = createFakeFriends('running')
  const operator = vi.spyOn(friends, 'operator')
  const first = await friends.state()
  if (!first.ok) throw new Error('no state')
  const view = (state: FriendsState) => <FriendsScreen bridge={{ friends } as LauncherBridge} friends={state} gameLocked={false} onNeedNickname={() => undefined} />
  const { rerender } = render(view(first.value))
  subscribe((state) => rerender(view(state)))
  const row = (name: string) => within(within(screen.getByRole('list', { name: 'Игроки' })).getByText(name).closest('li')!)
  return { operator, row }
}

describe('operators in the list of players', () => {
  it('the crown gives the rights and takes them back, and shows which it is', async () => {
    const { operator, row } = await open()
    const give = row('RedstoneCat').getByRole('button', { name: 'Сделать оператором: RedstoneCat' })
    expect(give.getAttribute('aria-pressed')).toBe('false')
    await userEvent.click(give)
    const take = await waitFor(() => row('RedstoneCat').getByRole('button', { name: 'Забрать права оператора: RedstoneCat' }))
    expect(take.getAttribute('aria-pressed')).toBe('true')
    await userEvent.click(take)
    await waitFor(() => row('RedstoneCat').getByRole('button', { name: 'Сделать оператором: RedstoneCat' }))
    expect(operator.mock.calls.map((c) => c.slice(1))).toEqual([['RedstoneCat', true], ['RedstoneCat', false]])
  })

  it('the host is an operator for good, and a friend without an account cannot be one', async () => {
    const { row } = await open()
    const host = row('Steve').getByRole<HTMLButtonElement>('button', { name: 'Хозяин, всегда оператор' })
    expect([host.disabled, host.getAttribute('aria-pressed')]).toEqual([true, 'true'])
    expect(row('Alex_99').getByRole<HTMLButtonElement>('button', { name: /войти в MC World/ }).disabled).toBe(true)
  })
})
