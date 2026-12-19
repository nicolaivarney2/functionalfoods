export interface PublishingSlot {
  date: string // YYYY-MM-DD format
  time: string // HH:MM format
  slotNumber: number // 1-4 for the day
  isOccupied: boolean
  recipeId?: string
  recipeTitle?: string
}

export interface SlotSchedule {
  recipeId: string
  recipeTitle: string
  scheduledDate: string
  scheduledTime: string
  slotNumber: number
  status: 'scheduled' | 'published'
}

export class SlotScheduler {
  // Define the 4 daily slots
  public static readonly DAILY_SLOTS = [
    { time: '07:00', slotNumber: 1 },
    { time: '12:00', slotNumber: 2 },
    { time: '15:30', slotNumber: 3 },
    { time: '20:30', slotNumber: 4 }
  ]

  // Antal opskrifter der kan udgives i samme slot (4 slots x 3 = 12 pr. dag)
  public static readonly RECIPES_PER_SLOT = 3

  /**
   * Postgres TIME-kolonner returnerer "07:00:00", mens slots er "07:00".
   * Normalisér til HH:MM, ellers ser ingen slots optaget ud.
   */
  static normalizeTime(time: string | null | undefined): string {
    return (time || '').slice(0, 5)
  }

  private static isTaken(occupied: SlotSchedule, date: string, time: string): boolean {
    return (
      occupied.scheduledDate === date &&
      this.normalizeTime(occupied.scheduledTime) === time &&
      occupied.status === 'scheduled'
    )
  }

  /** Antal planlagte opskrifter i et givent slot */
  static countInSlot(occupiedSlots: SlotSchedule[], date: string, time: string): number {
    return occupiedSlots.filter(occupied => this.isTaken(occupied, date, time)).length
  }

  /** Et slot er fuldt når det har RECIPES_PER_SLOT opskrifter */
  static isSlotFull(occupiedSlots: SlotSchedule[], date: string, time: string): boolean {
    return this.countInSlot(occupiedSlots, date, time) >= this.RECIPES_PER_SLOT
  }

  /**
   * Get the next available slot for a recipe
   */
  static getNextAvailableSlot(occupiedSlots: SlotSchedule[]): { date: string; time: string; slotNumber: number } {
    const now = new Date()
    const today = new Date(now)
    today.setHours(0, 0, 0, 0) // Start of today
    const maxDaysToCheck = 730 // Høj produktion (op mod 100/dag) kræver lang horisont
    
    for (let dayOffset = 0; dayOffset < maxDaysToCheck; dayOffset++) {
      const checkDate = new Date(today)
      checkDate.setDate(today.getDate() + dayOffset)
      const dateString = checkDate.toISOString().split('T')[0]
      
      // Check each slot for this day
      for (const slot of this.DAILY_SLOTS) {
        // If it's today, check if the slot time has already passed
        if (dayOffset === 0) {
          const slotDateTime = new Date(dateString + 'T' + slot.time + ':00')
          if (slotDateTime <= now) {
            continue // Skip this slot as it's already passed
          }
        }
        
        const isOccupied = this.isSlotFull(occupiedSlots, dateString, slot.time)
        
        if (!isOccupied) {
          return {
            date: dateString,
            time: slot.time,
            slotNumber: slot.slotNumber
          }
        }
      }
    }
    
    // Fallback: if no slots available in 30 days, use tomorrow at 07:00
    const tomorrow = new Date(today)
    tomorrow.setDate(today.getDate() + 1)
    return {
      date: tomorrow.toISOString().split('T')[0],
      time: '07:00',
      slotNumber: 1
    }
  }

  /**
   * Get multiple next available slots for batch imports
   */
  static getNextAvailableSlots(count: number, occupiedSlots: SlotSchedule[]): Array<{ date: string; time: string; slotNumber: number }> {
    const slots: Array<{ date: string; time: string; slotNumber: number }> = []
    const tempOccupiedSlots = [...occupiedSlots]
    
    for (let i = 0; i < count; i++) {
      const nextSlot = this.getNextAvailableSlot(tempOccupiedSlots)
      slots.push(nextSlot)
      
      // Add this slot to temp occupied slots to avoid duplicates
      tempOccupiedSlots.push({
        recipeId: `temp-${i}`,
        recipeTitle: `Temp Recipe ${i}`,
        scheduledDate: nextSlot.date,
        scheduledTime: nextSlot.time,
        slotNumber: nextSlot.slotNumber,
        status: 'scheduled'
      })
    }
    
    return slots
  }

  /**
   * Get all slots for a specific date
   */
  static getSlotsForDate(date: string, occupiedSlots: SlotSchedule[]): PublishingSlot[] {
    return this.DAILY_SLOTS.map(slot => {
      const occupiedSlot = occupiedSlots.find(occupied => this.isTaken(occupied, date, slot.time))
      const isOccupied = this.isSlotFull(occupiedSlots, date, slot.time)
      
      return {
        date,
        time: slot.time,
        slotNumber: slot.slotNumber,
        isOccupied,
        recipeId: occupiedSlot?.recipeId,
        recipeTitle: occupiedSlot?.recipeTitle
      }
    })
  }

  /**
   * Get slots for a date range
   */
  static getSlotsForDateRange(startDate: string, endDate: string, occupiedSlots: SlotSchedule[]): PublishingSlot[] {
    const slots: PublishingSlot[] = []
    const start = new Date(startDate)
    const end = new Date(endDate)
    
    for (let date = new Date(start); date <= end; date.setDate(date.getDate() + 1)) {
      const dateString = date.toISOString().split('T')[0]
      const daySlots = this.getSlotsForDate(dateString, occupiedSlots)
      slots.push(...daySlots)
    }
    
    return slots
  }

  /**
   * Format slot time for display
   */
  static formatSlotTime(time: string): string {
    const [hours] = time.split(':')
    const hour = parseInt(hours)
    if (hour === 7) return '07:00 (Morgen)'
    if (hour === 12) return '12:00 (Middag)'
    if (hour === 15) return '15:30 (Eftermiddag)'
    if (hour === 20) return '20:30 (Aften)'
    
    return time
  }

  /**
   * Get slot number from time
   */
  static getSlotNumberFromTime(time: string): number {
    const slot = this.DAILY_SLOTS.find(s => s.time === this.normalizeTime(time))
    return slot?.slotNumber || 1
  }

  /**
   * Check if a specific slot is available
   */
  static isSlotAvailable(date: string, time: string, occupiedSlots: SlotSchedule[]): boolean {
    return !this.isSlotFull(occupiedSlots, date, this.normalizeTime(time))
  }
}
