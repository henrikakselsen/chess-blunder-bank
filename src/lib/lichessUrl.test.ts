import { describe, expect, it } from 'vitest'
import { lichessPlayVsComputerUrl } from './lichessUrl'

describe('lichessPlayVsComputerUrl', () => {
  it('encodes the FEN and opens the play-vs-computer dialog', () => {
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3'
    expect(lichessPlayVsComputerUrl(` ${fen} `)).toBe(
      'https://lichess.org/?fen=r1bqkbnr%2Fpppp1ppp%2F2n5%2F4p3%2F4P3%2F5N2%2FPPPP1PPP%2FRNBQKB1R%20w%20KQkq%20-%202%203#ai',
    )
  })
})
