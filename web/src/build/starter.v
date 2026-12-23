// The 7-segment display counts 0 to 9, about once a second at 10 MHz.
// Input 0 makes it count faster.
module tt_um_counter (
    input  wire [7:0] ui_in,    // switches
    output wire [7:0] uo_out,   // 7-segment display
    input  wire [7:0] uio_in,
    output wire [7:0] uio_out,
    output wire [7:0] uio_oe,
    input  wire       ena,
    input  wire       clk,
    input  wire       rst_n
);
  reg [23:0] timer;
  reg [3:0] digit;
  wire [23:0] last = ui_in[0] ? 24'd999_999 : 24'd9_999_999;

  always @(posedge clk) begin
    if (!rst_n) begin
      timer <= 0;
      digit <= 0;
    end else if (timer >= last) begin
      timer <= 0;
      digit <= digit == 9 ? 4'd0 : digit + 4'd1;
    end else begin
      timer <= timer + 1;
    end
  end

  reg [6:0] segments;
  always @(*) begin
    case (digit)
      4'd0: segments = 7'b0111111;
      4'd1: segments = 7'b0000110;
      4'd2: segments = 7'b1011011;
      4'd3: segments = 7'b1001111;
      4'd4: segments = 7'b1100110;
      4'd5: segments = 7'b1101101;
      4'd6: segments = 7'b1111101;
      4'd7: segments = 7'b0000111;
      4'd8: segments = 7'b1111111;
      default: segments = 7'b1101111;
    endcase
  end

  assign uo_out = {1'b0, segments};
  assign uio_out = 8'b0;
  assign uio_oe = 8'b0;
endmodule
