use anchor_lang::prelude::*;
use anchor_lang::system_program::{allocate, assign, transfer, Allocate, Assign, Transfer};

use crate::errors::Pesa402Error;

/// Creates and allocates a program-owned PDA safely, tolerant of 1-lamport prefund griefing.
/// Funds `rent_minimum(space) + extra_lamports` from `payer` if needed, allocates `space`,
/// and assigns ownership to `crate::ID`.
pub fn create_pda_allow_prefund<'info>(
    payer: &AccountInfo<'info>,
    target: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    space: usize,
    extra_lamports: u64,
    signer_seeds: &[&[u8]],
) -> Result<()> {
    let rent = Rent::get()?.minimum_balance(space);
    let required_lamports = rent
        .checked_add(extra_lamports)
        .ok_or(Pesa402Error::MathOverflow)?;
    let current_lamports = target.lamports();
    if current_lamports < required_lamports {
        let diff = required_lamports
            .checked_sub(current_lamports)
            .ok_or(Pesa402Error::MathOverflow)?;
        transfer(
            CpiContext::new(
                system_program.key(),
                Transfer {
                    from: payer.clone(),
                    to: target.clone(),
                },
            ),
            diff,
        )?;
    }

    if target.data_len() == 0 {
        allocate(
            CpiContext::new_with_signer(
                system_program.key(),
                Allocate {
                    account_to_allocate: target.clone(),
                },
                &[signer_seeds],
            ),
            space as u64,
        )?;
    }

    if target.owner != &crate::ID {
        assign(
            CpiContext::new_with_signer(
                system_program.key(),
                Assign {
                    account_to_assign: target.clone(),
                },
                &[signer_seeds],
            ),
            &crate::ID,
        )?;
    }

    Ok(())
}

/// Closes a program-owned PDA by draining all lamports to `destination`, zeroing data,
/// assigning to SystemProgram, and reallocating to 0 (prevents account revival attacks).
pub fn close_pda_to<'info>(
    target: &AccountInfo<'info>,
    destination: &AccountInfo<'info>,
) -> Result<()> {
    require!(
        target.owner == &crate::ID,
        Pesa402Error::InvalidAccountOwner
    );
    let lamports = target.lamports();
    if lamports > 0 {
        let dest_lamports = destination
            .lamports()
            .checked_add(lamports)
            .ok_or(Pesa402Error::MathOverflow)?;
        **destination.try_borrow_mut_lamports()? = dest_lamports;
        **target.try_borrow_mut_lamports()? = 0;
    }
    target.assign(&anchor_lang::system_program::ID);
    target.resize(0)?;
    Ok(())
}

/// Derives canonical SPL Associated Token Address for `(wallet, mint)` under classic SPL Token.
pub fn canonical_ata(wallet: &Pubkey, mint: &Pubkey) -> Pubkey {
    anchor_spl::associated_token::get_associated_token_address(wallet, mint)
}
