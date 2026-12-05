//! Unchased — escrowed, performance-based creator sponsorship payouts.
//!
//! State machine
//! -------------
//! Campaign:  Active ──close_campaign──▶ Closed
//!
//! Claim:     (none) ──submit_claim──▶ Pending ──finalize_claim (window over)──▶ Paid
//!                                        │
//!                                        └─challenge_claim (window open)──▶ Challenged
//!                                                                              ├─resolve_claim(true)──▶ Paid
//!                                                                              └─resolve_claim(false)─▶ Rejected
//!
//! Each term carries at most one unresolved claim at a time (`has_pending`), so the
//! payout fixed at submission is still exact when the claim is paid.
//!
//! The whole program lives in this one file on purpose: it can be pasted straight
//! into Solana Playground (beta.solpg.io) as `src/lib.rs`.

use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked},
};

declare_id!("Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS");

/// Maximum number of terms a campaign can hold.
pub const MAX_TERMS: usize = 4;
/// Upper bound on the challenge window (30 days) so timestamp maths stays sane.
pub const MAX_CHALLENGE_WINDOW_SECS: i64 = 30 * 24 * 60 * 60;

#[program]
pub mod unchased {
    use super::*;

    /// Brand encodes the deal terms and escrows the maximum possible payout.
    pub fn create_campaign(
        ctx: Context<CreateCampaign>,
        campaign_id: u64,
        terms: Vec<TermKind>,
        challenge_window_secs: i64,
        deadline: i64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;

        require!(
            !terms.is_empty() && terms.len() <= MAX_TERMS,
            UnchasedError::InvalidTermCount
        );
        require!(
            challenge_window_secs > 0 && challenge_window_secs <= MAX_CHALLENGE_WINDOW_SECS,
            UnchasedError::InvalidChallengeWindow
        );
        require!(deadline > now, UnchasedError::DeadlineInPast);

        // The arbiter must be a third party.
        require_keys_neq!(
            ctx.accounts.arbiter.key(),
            ctx.accounts.brand.key(),
            UnchasedError::ArbiterNotNeutral
        );
        require_keys_neq!(
            ctx.accounts.arbiter.key(),
            ctx.accounts.creator.key(),
            UnchasedError::ArbiterNotNeutral
        );

        // Max payout = sum of every term's ceiling. Checked: an overflowing deal is rejected.
        let mut max_payout: u64 = 0;
        let mut stored_terms: Vec<Term> = Vec::with_capacity(terms.len());
        for kind in terms.into_iter() {
            kind.validate()?;
            max_payout = max_payout
                .checked_add(kind.max_payout())
                .ok_or(UnchasedError::MathOverflow)?;
            stored_terms.push(Term {
                kind,
                paid: 0,
                has_pending: false,
            });
        }

        require!(
            ctx.accounts.brand_token.amount >= max_payout,
            UnchasedError::InsufficientBrandFunds
        );

        let campaign = &mut ctx.accounts.campaign;
        campaign.brand = ctx.accounts.brand.key();
        campaign.creator = ctx.accounts.creator.key();
        campaign.arbiter = ctx.accounts.arbiter.key();
        campaign.mint = ctx.accounts.mint.key();
        campaign.vault = ctx.accounts.vault.key();
        campaign.campaign_id = campaign_id;
        campaign.challenge_window_secs = challenge_window_secs;
        campaign.deadline = deadline;
        campaign.total_funded = max_payout;
        campaign.total_paid = 0;
        campaign.total_refunded = 0;
        campaign.status = CampaignStatus::Active;
        campaign.bump = ctx.bumps.campaign;
        campaign.vault_bump = ctx.bumps.vault;
        campaign.terms = stored_terms;

        // Fund the escrow with exactly the maximum payout.
        token_interface::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.brand_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.brand.to_account_info(),
                },
            ),
            max_payout,
            ctx.accounts.mint.decimals,
        )?;

        // The vault was created in this instruction, so it must now hold exactly the
        // funded amount. (This also rejects mints that skim a transfer fee.)
        ctx.accounts.vault.reload()?;
        require!(
            ctx.accounts.vault.amount == max_payout,
            UnchasedError::VaultInvariantViolated
        );

        Ok(())
    }

    /// Creator files a claim against one term for one period.
    /// The (campaign, term, period) PDA is the idempotency key: it can exist only once.
    pub fn submit_claim(
        ctx: Context<SubmitClaim>,
        term_index: u8,
        period: u32,
        claimed_value: u64,
        evidence_hash: [u8; 32],
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let campaign = &mut ctx.accounts.campaign;
        let claim = &mut ctx.accounts.claim;

        // Replay protection. A freshly created claim account is zeroed, so a non-default
        // `campaign` field means this (campaign, term, period) was already claimed.
        require!(
            claim.campaign == Pubkey::default(),
            UnchasedError::ClaimAlreadyExists
        );
        require!(
            campaign.status == CampaignStatus::Active,
            UnchasedError::CampaignClosed
        );
        require!(now < campaign.deadline, UnchasedError::DeadlinePassed);

        let campaign_key = campaign.key();
        let term = campaign
            .terms
            .get_mut(term_index as usize)
            .ok_or(UnchasedError::InvalidTermIndex)?;
        require!(!term.has_pending, UnchasedError::TermHasPendingClaim);

        // Fails (never returns 0) when nothing is payable.
        let payout = term.payout_for(claimed_value)?;
        term.has_pending = true;

        claim.campaign = campaign_key;
        claim.term_index = term_index;
        claim.period = period;
        claim.claimed_value = claimed_value;
        claim.payout = payout;
        claim.evidence_hash = evidence_hash;
        claim.submitted_at = now;
        claim.resolved_at = 0;
        claim.status = ClaimStatus::Pending;
        claim.bump = ctx.bumps.claim;

        Ok(())
    }

    /// Brand disputes a pending claim while the challenge window is still open.
    /// Funds stay locked until the arbiter resolves it.
    pub fn challenge_claim(ctx: Context<ChallengeClaim>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let campaign = &ctx.accounts.campaign;
        let claim = &mut ctx.accounts.claim;

        require!(
            claim.status == ClaimStatus::Pending,
            UnchasedError::ClaimNotPending
        );
        let window_end = claim
            .submitted_at
            .checked_add(campaign.challenge_window_secs)
            .ok_or(UnchasedError::MathOverflow)?;
        require!(now < window_end, UnchasedError::ChallengeWindowClosed);

        claim.status = ClaimStatus::Challenged;
        Ok(())
    }

    /// Arbiter rules on a challenged claim: approve pays it, reject releases the term.
    pub fn resolve_claim(ctx: Context<ResolveClaim>, approve: bool) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;

        require!(
            ctx.accounts.claim.status == ClaimStatus::Challenged,
            UnchasedError::ClaimNotChallenged
        );

        if approve {
            pay_claim(
                &mut ctx.accounts.campaign,
                &mut ctx.accounts.claim,
                &mut ctx.accounts.vault,
                &ctx.accounts.creator_token,
                &ctx.accounts.mint,
                &ctx.accounts.token_program,
                now,
            )
        } else {
            let campaign = &mut ctx.accounts.campaign;
            let claim = &mut ctx.accounts.claim;
            let term = campaign
                .terms
                .get_mut(claim.term_index as usize)
                .ok_or(UnchasedError::InvalidTermIndex)?;
            term.has_pending = false;
            claim.status = ClaimStatus::Rejected;
            claim.resolved_at = now;
            Ok(())
        }
    }

    /// Silence pays: once the challenge window has passed, anyone can release a pending claim.
    pub fn finalize_claim(ctx: Context<FinalizeClaim>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;

        require!(
            ctx.accounts.claim.status == ClaimStatus::Pending,
            UnchasedError::ClaimNotPending
        );
        let window_end = ctx
            .accounts
            .claim
            .submitted_at
            .checked_add(ctx.accounts.campaign.challenge_window_secs)
            .ok_or(UnchasedError::MathOverflow)?;
        require!(now >= window_end, UnchasedError::ChallengeWindowOpen);

        pay_claim(
            &mut ctx.accounts.campaign,
            &mut ctx.accounts.claim,
            &mut ctx.accounts.vault,
            &ctx.accounts.creator_token,
            &ctx.accounts.mint,
            &ctx.accounts.token_program,
            now,
        )
    }

    /// After the deadline, with no unresolved claims, the brand takes back whatever was not earned.
    pub fn close_campaign(ctx: Context<CloseCampaign>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let campaign = &mut ctx.accounts.campaign;

        require!(
            campaign.status == CampaignStatus::Active,
            UnchasedError::CampaignClosed
        );
        require!(now >= campaign.deadline, UnchasedError::DeadlineNotReached);
        require!(
            campaign.terms.iter().all(|t| !t.has_pending),
            UnchasedError::PendingClaimsExist
        );

        let unearned = campaign
            .total_funded
            .checked_sub(campaign.total_paid)
            .ok_or(UnchasedError::MathOverflow)?;
        // Refund the whole vault. It can exceed `unearned` only if someone sent tokens
        // to the vault directly; it must never be less.
        let refund = ctx.accounts.vault.amount;
        require!(refund >= unearned, UnchasedError::VaultInvariantViolated);

        campaign.status = CampaignStatus::Closed;
        campaign.total_refunded = refund;

        if refund > 0 {
            let brand = campaign.brand;
            let id_bytes = campaign.campaign_id.to_le_bytes();
            let bump = [campaign.bump];
            let signer_seeds: &[&[u8]] =
                &[b"campaign", brand.as_ref(), id_bytes.as_ref(), bump.as_ref()];

            token_interface::transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    TransferChecked {
                        from: ctx.accounts.vault.to_account_info(),
                        mint: ctx.accounts.mint.to_account_info(),
                        to: ctx.accounts.brand_token.to_account_info(),
                        authority: campaign.to_account_info(),
                    },
                    &[signer_seeds],
                ),
                refund,
                ctx.accounts.mint.decimals,
            )?;
        }

        ctx.accounts.vault.reload()?;
        require!(
            ctx.accounts.vault.amount == 0,
            UnchasedError::VaultInvariantViolated
        );

        Ok(())
    }
}

/// The only place tokens leave the vault for the creator.
/// Updates `term.paid`, `campaign.total_paid` and the claim status together with the
/// transfer, then re-checks the vault invariant.
fn pay_claim<'info>(
    campaign: &mut Account<'info, Campaign>,
    claim: &mut Account<'info, Claim>,
    vault: &mut InterfaceAccount<'info, TokenAccount>,
    creator_token: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    token_program: &Interface<'info, TokenInterface>,
    now: i64,
) -> Result<()> {
    let payout = claim.payout;

    let term = campaign
        .terms
        .get_mut(claim.term_index as usize)
        .ok_or(UnchasedError::InvalidTermIndex)?;
    let new_paid = term
        .paid
        .checked_add(payout)
        .ok_or(UnchasedError::MathOverflow)?;
    require!(
        new_paid <= term.kind.max_payout(),
        UnchasedError::TermOverpaid
    );
    term.paid = new_paid;
    term.has_pending = false;

    let new_total_paid = campaign
        .total_paid
        .checked_add(payout)
        .ok_or(UnchasedError::MathOverflow)?;
    require!(
        new_total_paid <= campaign.total_funded,
        UnchasedError::VaultInvariantViolated
    );
    campaign.total_paid = new_total_paid;

    claim.status = ClaimStatus::Paid;
    claim.resolved_at = now;

    let brand = campaign.brand;
    let id_bytes = campaign.campaign_id.to_le_bytes();
    let bump = [campaign.bump];
    let signer_seeds: &[&[u8]] = &[b"campaign", brand.as_ref(), id_bytes.as_ref(), bump.as_ref()];

    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            token_program.to_account_info(),
            TransferChecked {
                from: vault.to_account_info(),
                mint: mint.to_account_info(),
                to: creator_token.to_account_info(),
                authority: campaign.to_account_info(),
            },
            &[signer_seeds],
        ),
        payout,
        mint.decimals,
    )?;

    // Invariant: the vault always covers everything still owed.
    // In normal operation this is an equality (vault == total_funded - total_paid).
    // It is enforced as ">=" so that nobody can freeze a campaign by sending stray
    // tokens to the vault; any such excess is returned to the brand at close.
    vault.reload()?;
    let outstanding = campaign
        .total_funded
        .checked_sub(campaign.total_paid)
        .ok_or(UnchasedError::MathOverflow)?;
    require!(
        vault.amount >= outstanding,
        UnchasedError::VaultInvariantViolated
    );

    Ok(())
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

#[derive(Accounts)]
#[instruction(campaign_id: u64)]
pub struct CreateCampaign<'info> {
    #[account(mut)]
    pub brand: Signer<'info>,

    /// CHECK: only recorded as the campaign's creator; does not sign here.
    pub creator: UncheckedAccount<'info>,

    /// CHECK: only recorded as the campaign's arbiter; does not sign here.
    pub arbiter: UncheckedAccount<'info>,

    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        init,
        payer = brand,
        space = Campaign::SPACE,
        seeds = [b"campaign", brand.key().as_ref(), campaign_id.to_le_bytes().as_ref()],
        bump
    )]
    pub campaign: Box<Account<'info, Campaign>>,

    #[account(
        init,
        payer = brand,
        seeds = [b"vault", campaign.key().as_ref()],
        bump,
        token::mint = mint,
        token::authority = campaign,
        token::token_program = token_program
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        mut,
        token::mint = mint,
        token::authority = brand,
        token::token_program = token_program
    )]
    pub brand_token: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(term_index: u8, period: u32)]
pub struct SubmitClaim<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,

    #[account(
        mut,
        seeds = [b"campaign", campaign.brand.as_ref(), campaign.campaign_id.to_le_bytes().as_ref()],
        bump = campaign.bump,
        has_one = creator @ UnchasedError::NotCreator
    )]
    pub campaign: Box<Account<'info, Campaign>>,

    // `init_if_needed` (instead of `init`) so that a repeated claim reaches the handler
    // and fails with the explicit `ClaimAlreadyExists` error rather than a generic
    // "account already in use" from the System Program. The handler refuses any
    // claim account that is not brand new.
    #[account(
        init_if_needed,
        payer = creator,
        space = Claim::SPACE,
        seeds = [
            b"claim",
            campaign.key().as_ref(),
            term_index.to_le_bytes().as_ref(),
            period.to_le_bytes().as_ref()
        ],
        bump
    )]
    pub claim: Box<Account<'info, Claim>>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ChallengeClaim<'info> {
    pub brand: Signer<'info>,

    #[account(
        seeds = [b"campaign", campaign.brand.as_ref(), campaign.campaign_id.to_le_bytes().as_ref()],
        bump = campaign.bump,
        has_one = brand @ UnchasedError::NotBrand
    )]
    pub campaign: Box<Account<'info, Campaign>>,

    #[account(
        mut,
        seeds = [
            b"claim",
            campaign.key().as_ref(),
            claim.term_index.to_le_bytes().as_ref(),
            claim.period.to_le_bytes().as_ref()
        ],
        bump = claim.bump,
        has_one = campaign @ UnchasedError::AccountMismatch
    )]
    pub claim: Box<Account<'info, Claim>>,
}

#[derive(Accounts)]
pub struct ResolveClaim<'info> {
    #[account(mut)]
    pub arbiter: Signer<'info>,

    #[account(
        mut,
        seeds = [b"campaign", campaign.brand.as_ref(), campaign.campaign_id.to_le_bytes().as_ref()],
        bump = campaign.bump,
        has_one = arbiter @ UnchasedError::NotArbiter,
        has_one = creator @ UnchasedError::AccountMismatch,
        has_one = mint @ UnchasedError::AccountMismatch,
        has_one = vault @ UnchasedError::AccountMismatch
    )]
    pub campaign: Box<Account<'info, Campaign>>,

    #[account(
        mut,
        seeds = [
            b"claim",
            campaign.key().as_ref(),
            claim.term_index.to_le_bytes().as_ref(),
            claim.period.to_le_bytes().as_ref()
        ],
        bump = claim.bump,
        has_one = campaign @ UnchasedError::AccountMismatch
    )]
    pub claim: Box<Account<'info, Claim>>,

    #[account(mut)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,

    /// CHECK: must equal `campaign.creator` (has_one above); only used to derive the payout account.
    pub creator: UncheckedAccount<'info>,

    #[account(
        init_if_needed,
        payer = arbiter,
        associated_token::mint = mint,
        associated_token::authority = creator,
        associated_token::token_program = token_program
    )]
    pub creator_token: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct FinalizeClaim<'info> {
    /// Anyone: pays the fee (and the creator's token account rent if it does not exist yet).
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        mut,
        seeds = [b"campaign", campaign.brand.as_ref(), campaign.campaign_id.to_le_bytes().as_ref()],
        bump = campaign.bump,
        has_one = creator @ UnchasedError::AccountMismatch,
        has_one = mint @ UnchasedError::AccountMismatch,
        has_one = vault @ UnchasedError::AccountMismatch
    )]
    pub campaign: Box<Account<'info, Campaign>>,

    #[account(
        mut,
        seeds = [
            b"claim",
            campaign.key().as_ref(),
            claim.term_index.to_le_bytes().as_ref(),
            claim.period.to_le_bytes().as_ref()
        ],
        bump = claim.bump,
        has_one = campaign @ UnchasedError::AccountMismatch
    )]
    pub claim: Box<Account<'info, Claim>>,

    #[account(mut)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,

    /// CHECK: must equal `campaign.creator` (has_one above); only used to derive the payout account.
    pub creator: UncheckedAccount<'info>,

    #[account(
        init_if_needed,
        payer = payer,
        associated_token::mint = mint,
        associated_token::authority = creator,
        associated_token::token_program = token_program
    )]
    pub creator_token: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CloseCampaign<'info> {
    #[account(mut)]
    pub brand: Signer<'info>,

    #[account(
        mut,
        seeds = [b"campaign", campaign.brand.as_ref(), campaign.campaign_id.to_le_bytes().as_ref()],
        bump = campaign.bump,
        has_one = brand @ UnchasedError::NotBrand,
        has_one = mint @ UnchasedError::AccountMismatch,
        has_one = vault @ UnchasedError::AccountMismatch
    )]
    pub campaign: Box<Account<'info, Campaign>>,

    #[account(mut)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        init_if_needed,
        payer = brand,
        associated_token::mint = mint,
        associated_token::authority = brand,
        associated_token::token_program = token_program
    )]
    pub brand_token: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

#[account]
pub struct Campaign {
    pub brand: Pubkey,
    pub creator: Pubkey,
    pub arbiter: Pubkey,
    pub mint: Pubkey,
    /// Token account PDA `["vault", campaign]`, owned by this campaign PDA.
    pub vault: Pubkey,
    pub campaign_id: u64,
    pub challenge_window_secs: i64,
    pub deadline: i64,
    pub total_funded: u64,
    pub total_paid: u64,
    pub total_refunded: u64,
    pub status: CampaignStatus,
    pub bump: u8,
    pub vault_bump: u8,
    pub terms: Vec<Term>,
}

impl Campaign {
    /// 8 discriminator + 5 pubkeys + 6 u64/i64 + status + 2 bumps + vec prefix + terms.
    pub const SPACE: usize = 8 + 32 * 5 + 8 * 6 + 1 + 1 + 1 + 4 + MAX_TERMS * Term::SIZE;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub struct Term {
    pub kind: TermKind,
    /// Total paid out against this term so far. Never exceeds `kind.max_payout()`.
    pub paid: u64,
    /// True while a claim on this term is Pending or Challenged.
    pub has_pending: bool,
}

impl Term {
    pub const SIZE: usize = TermKind::SIZE + 8 + 1;

    /// Payout for a claim of `value` against this term.
    /// Returns an error — never zero — when nothing is payable.
    pub fn payout_for(&self, value: u64) -> Result<u64> {
        match self.kind {
            TermKind::GatedFlat { amount } => {
                require!(self.paid == 0, UnchasedError::TermAlreadyPaid);
                require!(value >= 1, UnchasedError::ConditionNotMet);
                Ok(amount)
            }
            TermKind::ThresholdBonus { threshold, amount } => {
                require!(self.paid == 0, UnchasedError::TermAlreadyPaid);
                require!(value >= threshold, UnchasedError::ConditionNotMet);
                Ok(amount)
            }
            TermKind::PerUnit { rate, cap } => {
                // `value` is cumulative. Widen to u128 so value * rate cannot overflow,
                // then clamp to the cap (which fits in u64).
                let earned = (value as u128)
                    .checked_mul(rate as u128)
                    .ok_or(UnchasedError::MathOverflow)?
                    .min(cap as u128);
                let earned = u64::try_from(earned).map_err(|_| UnchasedError::MathOverflow)?;
                let payout = earned
                    .checked_sub(self.paid)
                    .ok_or(UnchasedError::NothingToPay)?;
                require!(payout > 0, UnchasedError::NothingToPay);
                Ok(payout)
            }
        }
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum TermKind {
    /// Fixed amount once a gate is met (claimed value >= 1), e.g. "video went live".
    GatedFlat { amount: u64 },
    /// Fixed bonus once a metric reaches a threshold, e.g. "100k views".
    ThresholdBonus { threshold: u64, amount: u64 },
    /// `rate` per unit of a cumulative metric, up to `cap` in total, e.g. "2 per signup".
    PerUnit { rate: u64, cap: u64 },
}

impl TermKind {
    /// 1 byte variant tag + the largest variant (two u64s).
    pub const SIZE: usize = 1 + 8 + 8;

    /// The most this term can ever pay; this is what the brand escrows for it.
    pub fn max_payout(&self) -> u64 {
        match *self {
            TermKind::GatedFlat { amount } => amount,
            TermKind::ThresholdBonus { amount, .. } => amount,
            TermKind::PerUnit { cap, .. } => cap,
        }
    }

    pub fn validate(&self) -> Result<()> {
        match *self {
            TermKind::GatedFlat { amount } => {
                require!(amount > 0, UnchasedError::InvalidTerm);
            }
            TermKind::ThresholdBonus { threshold, amount } => {
                require!(threshold > 0 && amount > 0, UnchasedError::InvalidTerm);
            }
            TermKind::PerUnit { rate, cap } => {
                require!(rate > 0 && cap > 0, UnchasedError::InvalidTerm);
            }
        }
        Ok(())
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum CampaignStatus {
    Active,
    Closed,
}

#[account]
pub struct Claim {
    pub campaign: Pubkey,
    pub term_index: u8,
    pub period: u32,
    /// The metric value the creator claims (cumulative for per-unit terms).
    pub claimed_value: u64,
    /// Payout fixed at submission from the term rules.
    pub payout: u64,
    pub evidence_hash: [u8; 32],
    pub submitted_at: i64,
    /// When the claim was paid or rejected (0 while unresolved).
    pub resolved_at: i64,
    pub status: ClaimStatus,
    pub bump: u8,
}

impl Claim {
    pub const SPACE: usize = 8 + 32 + 1 + 4 + 8 + 8 + 32 + 8 + 8 + 1 + 1;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum ClaimStatus {
    Pending,
    Challenged,
    Paid,
    Rejected,
}

// ---------------------------------------------------------------------------
// Errors (codes start at 6000, in this order — keep in sync with the app's error map)
// ---------------------------------------------------------------------------

#[error_code]
pub enum UnchasedError {
    #[msg("A campaign needs between 1 and 4 terms")]
    InvalidTermCount,
    #[msg("Term amounts, thresholds, rates and caps must be greater than zero")]
    InvalidTerm,
    #[msg("Challenge window must be between 1 second and 30 days")]
    InvalidChallengeWindow,
    #[msg("Deadline must be in the future")]
    DeadlineInPast,
    #[msg("The arbiter must be different from the brand and the creator")]
    ArbiterNotNeutral,
    #[msg("Brand token balance is too low to escrow the maximum payout")]
    InsufficientBrandFunds,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Only the campaign's brand can do this")]
    NotBrand,
    #[msg("Only the campaign's creator can do this")]
    NotCreator,
    #[msg("Only the campaign's arbiter can do this")]
    NotArbiter,
    #[msg("Campaign is closed")]
    CampaignClosed,
    #[msg("Campaign deadline has passed")]
    DeadlinePassed,
    #[msg("No term at that index")]
    InvalidTermIndex,
    #[msg("A claim already exists for this term and period")]
    ClaimAlreadyExists,
    #[msg("This term already has an unresolved claim")]
    TermHasPendingClaim,
    #[msg("Claimed value does not meet the term's condition")]
    ConditionNotMet,
    #[msg("This term has already been paid")]
    TermAlreadyPaid,
    #[msg("Nothing new to pay for this claimed value")]
    NothingToPay,
    #[msg("Claim is not pending")]
    ClaimNotPending,
    #[msg("Claim is not challenged")]
    ClaimNotChallenged,
    #[msg("Challenge window has closed")]
    ChallengeWindowClosed,
    #[msg("Challenge window is still open")]
    ChallengeWindowOpen,
    #[msg("Campaign deadline has not been reached")]
    DeadlineNotReached,
    #[msg("Campaign still has unresolved claims")]
    PendingClaimsExist,
    #[msg("Payout would exceed the term's maximum")]
    TermOverpaid,
    #[msg("Vault balance does not cover the campaign's outstanding obligations")]
    VaultInvariantViolated,
    #[msg("An account does not belong to this campaign")]
    AccountMismatch,
}
